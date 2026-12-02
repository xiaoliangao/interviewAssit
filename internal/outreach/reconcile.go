package outreach

import (
	"context"
	"database/sql"
	"encoding/json"

	"cv/internal/outward"
	"cv/internal/store/sqlitegen"
)

func currentActionStatus(ctx context.Context, q *sqlitegen.Queries, status string, id int64) string {
	if id == 0 {
		return status
	}
	switch status {
	case "", "ready", "queued", "intended", "clicked", "unknown", "staged":
		row, err := q.OutwardActionByID(ctx, id)
		if err == nil {
			if status == "staged" && (row.State == "intended" || row.State == "clicked") {
				return status
			}
			return row.State
		}
	}
	return status
}

// 用户核实或进程在账本提交后中断时，队列只补本机状态。
func (s *Service) reconcileConfirmed(ctx context.Context) error {
	if !s.mu.TryLock() {
		return nil
	}
	defer s.mu.Unlock()
	var greetings, attachments []string
	if err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		var err error
		greetings, err = q.OutreachConfirmedGreetings(ctx)
		if err != nil {
			return err
		}
		attachments, err = q.OutreachConfirmedAttachments(ctx)
		return err
	}); err != nil {
		return err
	}
	for _, raw := range greetings {
		if err := s.reconcileGreeting(ctx, raw); err != nil && s.deps.Log != nil {
			s.deps.Log.WarnContext(ctx, "BOSS 招呼快照待补写")
		}
	}
	for _, raw := range attachments {
		if err := s.reconcileAttachment(ctx, raw); err != nil && s.deps.Log != nil {
			s.deps.Log.WarnContext(ctx, "BOSS 附件快照待补写")
		}
	}
	return nil
}

func (s *Service) reconcileGreeting(ctx context.Context, raw string) error {
	var d savedDraft
	if err := json.Unmarshal([]byte(raw), &d); err != nil {
		return err
	}
	d.Status = string(outward.Confirmed)
	if err := s.finishGreeting(ctx, &d); err != nil {
		return err
	}
	if !d.AttachImage || d.ImageState != "" {
		return nil
	}
	// 核实发出后，附件从用户可见页面继续。
	d.ImageState = "ready_for_user"
	return s.saveDraft(ctx, &d)
}

func (s *Service) reconcileAttachment(ctx context.Context, raw string) error {
	var result taskResult
	if err := json.Unmarshal([]byte(raw), &result); err != nil {
		return err
	}
	if result.Resume != nil {
		var in ResumeParams
		if err := s.load(ctx, requestKey(result.TaskID), &in); err != nil {
			return err
		}
		return s.finishResume(ctx, in, &result)
	}
	var d savedDraft
	if err := json.Unmarshal([]byte(raw), &d); err != nil {
		return err
	}
	image, err := s.firstPage(ctx, d)
	if err != nil {
		return err
	}
	return s.freezeImage(ctx, &d, image)
}
