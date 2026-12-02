package applications

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"time"

	"cv/internal/apply"
	"cv/internal/core/proposals"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const (
	TailorTask       = "applications.tailor"
	RemindersTask    = "applications.reminders"
	CompanyRulesTask = "applications.company_rules"
	CardStale        = "application.stale"
)

type TailorInput struct {
	ApplicationID int64 `json:"application_id,omitempty"`
	JobID         int64 `json:"job_id"`
	TargetID      int64 `json:"target_id"`
	Applied       bool  `json:"applied,omitempty"`
	AppliedAt     int64 `json:"applied_at,omitempty"`
}

type tailorTaskInput struct {
	TailorInput
	JD string `json:"jd,omitempty"`
}

func (s *Service) EnqueueTailor(ctx context.Context, jobID, targetID int64, key, traceID string) (int64, error) {
	if s.deps.Queue == nil || s.deps.Resumes == nil {
		return 0, errors.New("定制简历任务不可用")
	}
	if jobID <= 0 || targetID <= 0 {
		return 0, errors.New("定制简历需要岗位和方向")
	}
	var task tasks.Task
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		var err error
		task, err = s.enqueueTailor(ctx, tx, TailorInput{JobID: jobID, TargetID: targetID}, key, traceID)
		if err != nil {
			return nil, err
		}
		return []store.Change{{Table: "tasks", ID: task.ID}}, nil
	})
	return task.ID, err
}

func (s *Service) enqueueTailor(ctx context.Context, tx *sql.Tx, in TailorInput, key, traceID string) (tasks.Task, error) {
	q := sqlitegen.New(tx)
	job, err := q.JobsByID(ctx, in.JobID)
	if err != nil {
		return tasks.Task{}, err
	}
	if _, err := q.ProfileTarget(ctx, in.TargetID); err != nil {
		return tasks.Task{}, err
	}
	params := tailorTaskInput{TailorInput: in}
	if in.Applied {
		params.JD = job.JdText.String
	}
	raw, err := json.Marshal(params)
	if err != nil {
		return tasks.Task{}, err
	}
	if key != "" {
		key = TailorTask + ":" + key
	}
	task, err := s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{
		Kind: TailorTask, Params: raw, IdempotencyKey: key, TraceID: traceID,
	})
	if err != nil || in.ApplicationID == 0 {
		return task, err
	}
	err = putSetting(ctx, q, settingKey("apply.active_tailor", in.ApplicationID),
		strconv.FormatInt(task.ID, 10), s.deps.Now().UnixMilli())
	return task, err
}

func (s *Service) TailorResult(ctx context.Context, taskID int64) (int64, error) {
	raw, err := s.deps.DB.GetSetting(ctx, settingKey("apply.tailor_result", taskID))
	if err != nil {
		return 0, err
	}
	return strconv.ParseInt(string(raw), 10, 64)
}

func (s *Service) runTailor(ctx context.Context, task tasks.Task) error {
	var params tailorTaskInput
	if json.Unmarshal([]byte(task.Params), &params) != nil || params.JobID <= 0 ||
		params.TargetID <= 0 || s.deps.Resumes == nil {
		return errors.New("定制简历任务参数无效")
	}
	active := func() (bool, error) {
		if params.ApplicationID == 0 {
			return true, nil
		}
		raw, err := s.deps.DB.GetSetting(ctx, settingKey("apply.active_tailor", params.ApplicationID))
		return string(raw) == strconv.FormatInt(task.ID, 10), err
	}
	if ok, err := active(); !ok || err != nil {
		return err
	}
	versionID, err := s.TailorResult(ctx, task.ID)
	if errors.Is(err, sql.ErrNoRows) {
		tasks.SetProgress(ctx, "正在生成定制简历")
		versionID, err = s.deps.Resumes.Tailor(ctx, params.JobID, params.TargetID)
		if err != nil {
			return err
		}
		if err := s.deps.DB.PutSetting(ctx, settingKey("apply.tailor_result", task.ID), []byte(strconv.FormatInt(versionID, 10))); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	if params.ApplicationID == 0 {
		return nil
	}
	s.addMu.Lock()
	defer s.addMu.Unlock()
	if ok, err := active(); !ok || err != nil {
		return err
	}
	if err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		app, err := q.ApplicationGet(ctx, params.ApplicationID)
		if err != nil || !canStartApply(apply.Status(app.Status)) {
			return nil, err
		}
		return s.attachVersion(ctx, q, app.ID, versionID)
	}); err != nil || !params.Applied {
		return err
	}
	file, err := s.deps.Resumes.Final(ctx, versionID)
	if err != nil {
		return err
	}
	tasks.SetProgress(ctx, "正在保存投递快照")
	return s.finishManual(ctx, params.ApplicationID, params.JD, &file, nil, params.AppliedAt)
}

// EnsureSchedules 在启动时建立每日一次的本地提醒任务。
func (s *Service) EnsureSchedules(ctx context.Context) error {
	if s.deps.Queue == nil || s.deps.Proposals == nil {
		return errors.New("投递提醒任务未接入")
	}
	now := s.deps.Now()
	_, err := s.deps.DB.EnsureSchedule(ctx, sqlitegen.InsertScheduleParams{
		Rule: "daily 09:00", TaskKind: RemindersTask, Params: "{}",
		CreatedAt: localDay(now).UnixMilli(), UpdatedAt: now.UnixMilli(),
	})
	return err
}

func (s *Service) reminderTask(ctx context.Context, task tasks.Task) error {
	return s.RunReminders(ctx, task.ID)
}

func (s *Service) RunReminders(ctx context.Context, taskID int64) error {
	if s.deps.Proposals == nil || taskID <= 0 {
		return errors.New("投递提醒需要任务编号及卡片服务")
	}
	s.reminderMu.Lock()
	defer s.reminderMu.Unlock()
	return errors.Join(s.staleReminders(ctx, taskID), s.referralReminders(ctx, taskID))
}

func (s *Service) staleReminders(ctx context.Context, taskID int64) error {
	cutoff := s.deps.Now().Add(-14 * 24 * time.Hour).UnixMilli()
	var rows []sqlitegen.ApplicationManualStaleRow
	if err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		rows, err = sqlitegen.New(tx).ApplicationManualStale(ctx, cutoff)
		return err
	}); err != nil {
		return err
	}
	for _, row := range rows {
		raw, err := json.Marshal(struct {
			ApplicationID int64 `json:"application_id"`
		}{row.ID})
		if err != nil {
			return err
		}
		_, err = s.deps.Proposals.Create(ctx, proposals.Draft{
			Kind: CardStale, Source: proposals.FromTask, SourceID: taskID,
			DedupeKey: fmt.Sprintf("%s:%d", CardStale, row.ID),
			Title:     row.Company + " · " + row.Title + "已有 14 天没有进展",
			Items: []proposals.DraftItem{{
				Summary: "查看投递并更新状态", Payload: raw, Target: appRef(row.ID), TargetUpdatedAt: row.UpdatedAt,
			}},
		})
		if err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) referralReminders(ctx context.Context, taskID int64) error {
	now := s.deps.Now()
	var rows []sqlitegen.Company
	if err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		rows, err = sqlitegen.New(tx).ApplicationReferrals(ctx)
		return err
	}); err != nil {
		return err
	}
	for _, row := range rows {
		var referral Referral
		if err := json.Unmarshal([]byte(row.Referral.String), &referral); err != nil {
			return err
		}
		if referral.ExpiresAt <= now.UnixMilli() || referral.ExpiresAt > now.Add(referralReminderLead).UnixMilli() {
			continue
		}
		key := fmt.Sprintf("%s:%d:%d", CardReferralExpiring, row.ID, referral.ExpiresAt)
		var seen int64
		if err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
			var err error
			seen, err = sqlitegen.New(tx).ApplicationReminderExists(ctx, sqlitegen.ApplicationReminderExistsParams{
				Kind: CardReferralExpiring, DedupeKey: key,
			})
			return err
		}); err != nil {
			return err
		}
		if seen != 0 {
			continue
		}
		raw, err := json.Marshal(struct {
			CompanyID int64 `json:"company_id"`
			ExpiresAt int64 `json:"expires_at"`
		}{row.ID, referral.ExpiresAt})
		if err != nil {
			return err
		}
		expires := time.UnixMilli(referral.ExpiresAt)
		_, err = s.deps.Proposals.Create(ctx, proposals.Draft{
			Kind: CardReferralExpiring, Source: proposals.FromTask, SourceID: taskID,
			DedupeKey: key, Expires: &expires, Title: row.Name + "的内推码即将到期",
			Items: []proposals.DraftItem{{Summary: "知道了", Payload: raw}},
		})
		if err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) QueueCompanyRules(ctx context.Context, in RuleInput) (int64, error) {
	return s.QueueCompanyRulesTx(ctx, nil, in)
}

func (s *Service) QueueCompanyRulesTx(ctx context.Context, tx *sql.Tx, in RuleInput) (int64, error) {
	if s.deps.Queue == nil || s.deps.Caller == nil || s.deps.Proposals == nil || in.CompanyID <= 0 {
		return 0, errors.New("校招规则提取服务参数或依赖不完整")
	}
	if _, err := webURL(in.SourceURL); err != nil {
		return 0, err
	}
	raw, err := json.Marshal(in)
	if err != nil {
		return 0, err
	}
	spec := tasks.Spec{Kind: CompanyRulesTask, Params: raw}
	if tx == nil {
		task, err := s.deps.Queue.Enqueue(ctx, spec)
		return task.ID, err
	}
	task, err := s.deps.Queue.EnqueueTx(ctx, tx, spec)
	return task.ID, err
}

func (s *Service) runCompanyRules(ctx context.Context, task tasks.Task) error {
	var in RuleInput
	if err := json.Unmarshal([]byte(task.Params), &in); err != nil {
		return err
	}
	_, err := s.proposeCompanyRules(ctx, in, task.ID, task.TraceID)
	return err
}
