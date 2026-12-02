package outreach

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"strings"
	"time"

	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/jobs"
	"cv/internal/outward"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

func (s *Service) selectedJob(ctx context.Context, id int64) (sqlitegen.Job, string, error) {
	var row sqlitegen.Job
	var reason string
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		row, err = sqlitegen.New(tx).JobsByID(ctx, id)
		if err != nil {
			return err
		}
		if row.Status != "open" {
			reason = "岗位已关闭或归档"
			return nil
		}
		var status string
		err = tx.QueryRowContext(ctx, `SELECT status FROM applications WHERE job_id=? AND status<>'draft' LIMIT 1`, id).Scan(&status)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if status == "greeted" {
			reason = "已打过招呼"
		} else {
			reason = "已有投递记录"
		}
		return nil
	})
	return row, reason, err
}

func (s *Service) prepareJob(ctx context.Context, d *savedDraft, level apply.Level) error {
	row, reason, err := s.selectedJob(ctx, d.JobID)
	if err != nil {
		return err
	}
	if reason != "" {
		d.Status, d.Reason = "skipped", reason
		return nil
	}
	if row.Detail != string(jobs.Summary) && strings.TrimSpace(row.JdText.String) != "" {
		return nil
	}
	if level != apply.LevelDraft {
		left, err := s.remaining(ctx, false)
		if err != nil {
			return err
		}
		if left == 0 {
			d.Status, d.Reason = "quota", ErrQuota.Error()
			return nil
		}
	}
	if row.Url.String == "" || s.deps.JobChat == nil || s.deps.Jobs == nil {
		d.Status, d.Reason = "skipped", "缺少可读取的岗位详情"
		return nil
	}
	posting, err := s.deps.JobChat.GreetingDetail(ctx, row.Url.String)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if errors.Is(err, browser.ErrPaused) || errors.Is(err, browser.ErrOffline) {
			return err
		}
		if errors.Is(err, boss.ErrDailyLimit) {
			d.Status, d.Reason = "quota", greetingAccessLimitReason
			return nil
		}
		d.Status, d.Reason = "skipped", "未能读取岗位详情："+err.Error()
		return s.handleGreetingBlock(ctx, d.TaskID, err)
	}
	if posting.Platform != platform || posting.ExternalID != row.ExternalID || posting.Detail != jobs.Full || strings.TrimSpace(posting.JD) == "" {
		d.Status, d.Reason = "skipped", "未能取得所选岗位的完整职位描述"
		return nil
	}
	posting.Source, posting.SourceRef = jobs.FromCollect, fmt.Sprintf("task:%d", d.TaskID)
	_, err = s.deps.Jobs.Upsert(ctx, []jobs.Posting{posting})
	return err
}

const greetingAccessLimitReason = "今天 BOSS 的读取额度用完了，明天再试"

func greetingBlock(err error) *browser.BlockedError {
	if errors.Is(err, boss.ErrLoginRequired) {
		return &browser.BlockedError{Platform: platform, Kind: "login", Detail: "请在浏览器登录 BOSS 直聘"}
	}
	var b *browser.BlockedError
	errors.As(err, &b)
	return b
}

func (s *Service) handleGreetingBlock(ctx context.Context, taskID int64, err error) error {
	if b := greetingBlock(err); b != nil {
		return errors.Join(b, s.report(ctx, taskID, b))
	}
	return nil
}

// 按上一条已执行意图的时间限速，确认卡的每个条目即使分属不同任务也沿用同一间隔。
func (s *Service) paceGreeting(ctx context.Context) error {
	var last sql.NullInt64
	if err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT max(updated_at) FROM outward_actions WHERE kind='greet' AND task_id IS NOT NULL`).Scan(&last)
	}); err != nil {
		return err
	}
	if !last.Valid {
		return nil
	}
	until := time.UnixMilli(last.Int64).Add(time.Duration(15+rand.IntN(31)) * time.Second)
	timer := time.NewTimer(until.Sub(s.deps.Now()))
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func (s *Service) greetFromJob(ctx context.Context, task tasks.Task, d *savedDraft, row sqlitegen.OutreachJobRow, address string, approvedID int64, manual bool) error {
	if s.deps.JobChat == nil || manual && s.deps.Visible == nil {
		return errors.New("BOSS 浏览器尚未就绪")
	}
	job := boss.GreetingJob{Key: row.ExternalID, URL: address, Title: row.Title, Company: row.Company}
	open := boss.PageOpener(nil)
	if manual {
		open = s.deps.Visible
	}
	id := approvedID
	if id == 0 {
		raw, _ := json.Marshal(apply.Greeting{Text: d.Text})
		a, err := s.deps.Outward.Reserve(ctx, outward.Intent{Kind: outward.Greet, TargetRef: jobRef(d.JobID), Payload: raw, TraceID: task.TraceID})
		if errors.Is(err, outward.ErrDuplicate) {
			d.Status, d.Reason = "duplicate", "这个岗位已有沟通意图或回执"
			return s.saveDraft(ctx, d)
		}
		if err != nil {
			return err
		}
		id = a.ID
	}
	d.ActionID = id
	if err := s.saveDraft(ctx, d); err != nil {
		return err
	}
	var p browser.Page
	var release func()
	defer func() {
		if release != nil {
			release()
		}
	}()
	var before, after boss.Chat
	var automatic bool
	var skipReason error
	// 只有明确的核对失败能证明自拟招呼尚未发出；浏览器点击丢失回执时仍由账本复核。
	refuse := func(step string, err error) error {
		var mismatch *browser.StructureError
		for _, reason := range []error{boss.ErrPriorMessages, boss.ErrWrongThread, boss.ErrComposerOccupied,
			boss.ErrChatChanged, boss.ErrGreetingUnrecognized} {
			if errors.Is(err, reason) {
				skipReason = reason
				break
			}
		}
		if errors.As(err, &mismatch) {
			skipReason = boss.ErrGreetingUnrecognized
		}
		if skipReason == nil {
			return err
		}
		log := s.deps.Log
		var control *boss.GreetingControlError
		if errors.As(err, &control) {
			skipReason = control
			if log != nil {
				log = log.With("control", control.Control, "candidates", control.Candidates)
			}
		}
		if log != nil && p != nil {
			boss.LogGreetingOutline(ctx, log.With("reason", skipReason.Error()), p, step)
		}
		return errors.Join(browser.ErrNotClicked, skipReason)
	}
	var cause error
	content := boss.Content{Kind: boss.ChatText, Text: d.Text, Greeting: true, Job: &job}
	a, runErr := s.deps.Outward.Run(ctx, id, task, func(ctx context.Context, a outward.Action) error {
		var err error
		p, release, err = s.deps.JobChat.OpenGreeting(ctx, job, open)
		if err != nil {
			cause = err
			return errors.Join(browser.ErrNotClicked, err)
		}
		if err = s.deps.JobChat.EnterGreeting(ctx, p, job, a); err != nil {
			cause = err
			return refuse("岗位入口", err)
		}
		step := "沟通窗口"
		d.Thread, automatic, err = s.deps.JobChat.GreetingDestination(ctx, p, job)
		if err == nil && automatic {
			d.Reason = "BOSS 已发送自动招呼语。如需使用自拟内容，请在 BOSS 关闭自动招呼语。"
			err = s.saveDraft(ctx, d)
		}
		if err == nil && !automatic {
			step = "聊天页填写"
			before, err = s.writeFirstGreeting(ctx, p, d, row, content, a, manual)
		}
		if err != nil {
			cause = err
			if errors.Is(err, boss.ErrDailyLimit) {
				return errors.Join(browser.ErrNotClicked, err)
			}
			refusal := refuse(step, err)
			if skipReason != nil {
				return refusal
			}
			if b := greetingBlock(err); b != nil {
				return b
			}
			return fmt.Errorf("沟通入口已点击，结果未确认：%v", err)
		}
		return nil
	}, func(ctx context.Context, _ outward.Action) (json.RawMessage, bool, error) {
		if automatic {
			return json.RawMessage(`{"automatic":true}`), true, nil
		}
		var ok bool
		var err error
		after, ok, err = s.waitGreetingReceipt(ctx, p, d.Recipient, row, before, content, manual)
		cause = err
		if !ok || err != nil {
			return nil, false, err
		}
		if manual {
			d.CustomGreeting = true
			if err := s.saveDraft(ctx, d); err != nil {
				return nil, false, err
			}
		}
		raw, _ := json.Marshal(map[string]any{"kind": "text", "own_messages": 1, "confirmed_at": s.deps.Now().UnixMilli()})
		return raw, true, nil
	})
	record := context.WithoutCancel(ctx)
	if a.State == outward.Intended {
		return runErr
	}
	d.Status = string(a.State)
	if a.State == outward.Failed && errors.Is(cause, boss.ErrDailyLimit) {
		d.Status, d.Reason = "quota", greetingAccessLimitReason
	} else if a.State == outward.Failed && skipReason != nil {
		d.Status, d.Reason = "skipped", skipReason.Error()
	} else if cause != nil {
		d.Reason = cause.Error()
	}
	if a.State == outward.Unknown && cause == nil {
		d.Reason = outward.ErrUnknownOutcome.Error()
	}
	if err := s.saveDraft(record, d); err != nil {
		return errors.Join(runErr, err)
	}
	if err := s.handleGreetingBlock(record, task.ID, cause); err != nil {
		return errors.Join(runErr, err)
	}
	if a.State == outward.Failed {
		if skipReason != nil {
			return nil
		}
		return s.report(record, task.ID, cause)
	}
	if a.State != outward.Confirmed {
		return runErr
	}
	if err := s.storeMessages(record, after, d.ApplicationID); err != nil {
		return err
	}
	return s.finishGreeting(record, d)
}

func (s *Service) writeFirstGreeting(ctx context.Context, p browser.Page, d *savedDraft, row sqlitegen.OutreachJobRow, content boss.Content, a outward.Action, manual bool) (boss.Chat, error) {
	before, err := s.chat(ctx, p, d.Thread, row)
	if err != nil {
		return before, err
	}
	for _, m := range before.Messages {
		if m.Direction != "system" {
			return before, boss.ErrPriorMessages
		}
	}
	d.Baseline = chatDigest(before.Messages)
	if err := s.saveDraft(ctx, d); err != nil {
		return before, err
	}
	if manual {
		err = s.deps.Boss.Stage(ctx, p, before, content)
	} else {
		err = s.deps.Boss.Send(ctx, p, before, content, a)
	}
	if err != nil {
		return before, err
	}
	if manual {
		d.Status = "staged"
		tasks.SetProgress(ctx, "请在 BOSS 对话里按「发送」")
	} else {
		d.CustomGreeting = true
	}
	return before, s.saveDraft(ctx, d)
}
