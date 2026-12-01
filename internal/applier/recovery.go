package applier

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"cv/internal/outward"
	"cv/internal/store/sqlitegen"
)

func (s *Service) completeAutomatic(ctx context.Context, r *checkpoint, slot *runSlot) error {
	r.Status, r.Receipt, r.SuccessPage = "submission_pending", "automatic_success", true
	if err := s.save(ctx, r); err != nil {
		return err
	}
	_, err := s.finishSubmission(ctx, r, slot)
	return err
}

// Recover 在任务队列完成恢复后补齐自动提交卡和已取得回执的材料。
func (s *Service) Recover(ctx context.Context) error {
	var ids []int64
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		ids, err = sqlitegen.New(tx).PendingAutomaticApplications(ctx)
		return err
	})
	if err != nil {
		return err
	}
	var result error
	for _, id := range ids {
		slot := s.slot(id)
		if !slot.mu.TryLock() {
			continue
		}
		r, err := s.load(ctx, id)
		if err == nil && r.Automatic && (r.Status == "submission_inflight" || r.Status == "submission_pending") {
			err = s.recoverAutomatic(ctx, &r, slot)
		}
		slot.mu.Unlock()
		result = errors.Join(result, err)
	}
	return result
}

func (s *Service) recoverAutomatic(ctx context.Context, r *checkpoint, slot *runSlot) error {
	ledger, ok := s.deps.Outward.(submitLedger)
	if !ok {
		return outward.ErrNotRunnable
	}
	action, err := ledger.Get(ctx, r.ActionID)
	if err != nil {
		return err
	}
	switch action.State {
	case outward.Confirmed:
		var receipt Submission
		if json.Unmarshal(action.Receipt, &receipt) == nil && receipt.Source == "automatic_success" &&
			receipt.ApplicationID == r.ApplicationID && receipt.SuccessPage {
			return s.completeAutomatic(ctx, r, slot)
		}
		// 「结果不明」卡可能已由用户核实，补齐本地投递材料。
		r.Status, r.Receipt = "submission_pending", "automatic_unknown"
		_, err := s.finishSubmission(ctx, r, slot)
		return err
	case outward.Unknown:
		if r.Status == "submission_pending" && r.ProposalID != 0 {
			return nil
		}
		return s.proposeSubmission(ctx, r, "automatic_unknown", false)
	case outward.Canceled:
		r.Automatic, r.ActionID = false, 0
		r.Status, r.Reason, r.Message = "ready", "submission_canceled", "已确认未提交，请在网页核对"
		return s.save(ctx, r)
	case outward.Failed:
		r.Automatic, r.ActionID = false, 0
		r.Status, r.Reason, r.Message = "ready", "submit_gate", "页面未接受提交点击，请核对后在网页提交"
		if r.SubmitGate != nil {
			r.SubmitGate.Allowed = false
			r.SubmitGate.Reasons = []string{r.Message}
		}
		return s.save(ctx, r)
	case outward.Intended:
		if action.TaskID == 0 {
			// 没有认领记账时 Submit 无法运行。交给用户，恢复过程永不再次点击。
			r.Automatic = false
			r.Status, r.Reason, r.Message = "ready", "before_submit", "自动提交在点击前中断，请在网页核对"
			return s.save(ctx, r)
		}
	}
	// 已认领的意图由 outward 在租约到期后转为 unknown。
	return nil
}
