package outreach

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/outward"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

func digest(raw []byte) string { return fmt.Sprintf("%x", sha256.Sum256(raw)) }

func chatDigest(rows []boss.Message) string {
	raw, _ := json.Marshal(append([]boss.Message{}, rows...))
	return strconv.Itoa(len(rows)) + ":" + digest(raw)
}

func matchingPrefix(baseline string, rows []boss.Message) (int, bool) {
	count, _, _ := strings.Cut(baseline, ":")
	i, err := strconv.Atoi(count)
	return i, err == nil && i >= 0 && i <= len(rows) && chatDigest(rows[:i]) == baseline
}

func (s *Service) Threads(ctx context.Context, p browser.Page) ([]boss.Thread, error) {
	threads, err := s.deps.Boss.Threads(ctx, p)
	if err != nil && s.deps.Queue != nil {
		var blocked *browser.BlockedError
		if errors.As(err, &blocked) {
			err = errors.Join(err, s.deps.Queue.PausePlatform(ctx, platform, blocked.Detail, blocked.Kind))
		}
	}
	return threads, err
}

// Read 只把聊天原文写到本机，并检查是否已有待发简历图需要排队。
func (s *Service) Read(ctx context.Context, p browser.Page, in Recipient) (boss.Chat, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	job, err := s.job(ctx, in)
	if err != nil {
		return boss.Chat{}, err
	}
	c, err := s.chat(ctx, p, in.Thread, job)
	if err != nil {
		var blocked *browser.BlockedError
		if errors.As(err, &blocked) && s.deps.Queue != nil {
			err = errors.Join(err, s.deps.Queue.PausePlatform(ctx, platform, blocked.Detail, blocked.Kind))
		}
		return c, err
	}
	if err := s.storeMessages(ctx, c, in.ApplicationID); err != nil {
		return c, err
	}
	return c, s.scheduleWaitingImages(ctx, c)
}

func (s *Service) storeMessages(ctx context.Context, c boss.Chat, appID int64) error {
	if len(c.Messages) == 0 {
		return nil
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		var changes []store.Change
		now := s.deps.Now().UnixMilli()
		duplicates := make(map[string]int)
		for _, row := range c.Messages {
			if row.Direction != "in" && row.Direction != "out" {
				continue
			}
			key := "id:" + row.ID
			if row.ID == "" {
				hash := chatDigest([]boss.Message{row})
				duplicates[hash]++
				key = hash + ":" + strconv.Itoa(duplicates[hash])
			}
			when := row.Time
			if when == 0 {
				when = now
			}
			meta, _ := json.Marshal(map[string]string{"boss_key": key, "kind": row.Kind})
			id, err := q.OutreachInsertMessage(ctx, sqlitegen.OutreachInsertMessageParams{
				ThreadKey: c.ThreadKey, Direction: row.Direction, ApplicationID: sql.NullInt64{Int64: appID, Valid: appID > 0},
				Body: row.Text, Parsed: sql.NullString{String: string(meta), Valid: true},
				ReceivedAt: when, CreatedAt: now, BossKey: sql.NullString{String: key, Valid: true},
			})
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return nil, err
			}
			changes = append(changes, store.Change{Table: "messages", ID: id})
		}
		return changes, nil
	})
}

func (s *Service) linkMessages(ctx context.Context, key string, id int64) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		ids, err := sqlitegen.New(tx).OutreachLinkMessages(ctx, sqlitegen.OutreachLinkMessagesParams{
			ThreadKey: key, ApplicationID: sql.NullInt64{Int64: id, Valid: true},
		})
		changes := make([]store.Change, 0, len(ids))
		for _, id := range ids {
			changes = append(changes, store.Change{Table: "messages", ID: id})
		}
		return changes, err
	})
}

func sendMatches(before, after []boss.Message, content boss.Content) (bool, bool) {
	if len(after) < len(before) || !slices.Equal(before, after[:len(before)]) {
		return false, false
	}
	own := []boss.Message{}
	for _, row := range after[len(before):] {
		if row.Direction == "out" {
			own = append(own, row)
		}
	}
	if len(own) == 0 {
		return false, true
	}
	return len(own) == 1 && own[0].Kind == content.Kind &&
		(content.Kind != boss.ChatText || cleanText(own[0].Text) == content.Text), false
}

func matchesDigest(baseline string, after []boss.Message, content boss.Content) bool {
	i, found := matchingPrefix(baseline, after)
	if !found {
		return false
	}
	ok, _ := sendMatches(after[:i], after, content)
	return ok
}

// 前台保留当前对话等用户亲自发送；关页、切换对话或任务取消都结束观察。
func (s *Service) waitGreetingReceipt(ctx context.Context, p browser.Page, in Recipient, job sqlitegen.OutreachJobRow, before boss.Chat, content boss.Content, manual bool) (boss.Chat, bool, error) {
	if !manual {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 6*time.Second)
		defer cancel()
	}
	for {
		if err := p.WaitIdle(ctx, 450*time.Millisecond); err != nil {
			return boss.Chat{}, false, err
		}
		after, err := s.chat(ctx, p, in.Thread, job)
		if err != nil {
			return after, false, err
		}
		matched, wait := sendMatches(before.Messages, after.Messages, content)
		if matched || !wait {
			return after, matched, nil
		}
		interval := 350 * time.Millisecond
		if manual {
			interval = time.Second
		}
		timer := time.NewTimer(interval)
		select {
		case <-ctx.Done():
			timer.Stop()
			return after, false, nil
		case <-timer.C:
		}
	}
}

func (s *Service) runOutward(ctx context.Context, task tasks.Task, actionID int64, in Recipient, job sqlitegen.OutreachJobRow, p browser.Page, before boss.Chat, content boss.Content) (outward.Action, boss.Chat, error) {
	var after boss.Chat
	a, err := s.deps.Outward.Run(ctx, actionID, task,
		func(ctx context.Context, a outward.Action) error {
			return s.deps.Boss.Send(ctx, p, before, content, a)
		}, func(ctx context.Context, _ outward.Action) (json.RawMessage, bool, error) {
			var ok bool
			var err error
			after, ok, err = s.waitGreetingReceipt(ctx, p, in, job, before, content, false)
			if !ok || err != nil {
				return nil, false, err
			}
			raw, _ := json.Marshal(map[string]any{"kind": content.Kind, "own_messages": 1, "confirmed_at": s.deps.Now().UnixMilli()})
			return raw, true, nil
		})
	if after.ThreadKey != "" {
		err = errors.Join(err, s.storeMessages(context.WithoutCancel(ctx), after, in.ApplicationID))
	}
	if a.State == outward.Unknown {
		err = errors.Join(err, s.report(ctx, task.ID, err))
	}
	if s.deps.Log != nil {
		s.deps.Log.DebugContext(ctx, "BOSS 发送状态", "action_id", a.ID, "state", a.State)
	}
	return a, after, err
}

// ConfirmGreeting 回读用户亲自点击发送的一条招呼语。
func (s *Service) ConfirmGreeting(ctx context.Context, p browser.Page, draftID string) (Draft, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var d savedDraft
	if err := s.load(ctx, draftKey(draftID), &d); err != nil {
		return Draft{}, err
	}
	if d.Status != "staged" {
		return d.Draft, ErrManualOnly
	}
	job, err := s.job(ctx, d.Recipient)
	if err != nil {
		return d.Draft, err
	}
	c, err := s.chat(ctx, p, d.Thread, job)
	if err != nil {
		return d.Draft, errors.Join(err, s.report(ctx, d.TaskID, err))
	}
	if !matchesDigest(d.Baseline, c.Messages, boss.Content{Kind: boss.ChatText, Text: d.Text}) {
		return d.Draft, outward.ErrUnknownOutcome
	}
	d.Status = "confirmed"
	if err := s.storeMessages(ctx, c, d.ApplicationID); err != nil {
		return d.Draft, err
	}
	if err := s.finishGreeting(ctx, &d); err != nil {
		return d.Draft, err
	}
	if d.AttachImage {
		d.ImageState = "ready_for_user"
		if c.ImageLocked {
			d.ImageState, d.ImageBaseline = "waiting_reply", chatDigest(c.Messages)
		}
		err = s.saveDraft(ctx, &d)
	}
	return d.Draft, err
}

func (s *Service) applied(ctx context.Context, in Recipient, frozen apply.ResumeFile) (int64, error) {
	app, err := s.deps.Apps.Ensure(ctx, in.JobID, in.TargetID, platform)
	if err != nil {
		return 0, err
	}
	if app.Channel != platform {
		return 0, errors.New("投递记录渠道和 BOSS 不符")
	}
	if err := s.deps.Apps.Freeze(ctx, apply.FreezeInput{
		ApplicationID: app.ID, Resume: &frozen,
	}); err != nil {
		return app.ID, err
	}
	if err := s.deps.Resumes.Freeze(ctx, frozen.VersionID); err != nil {
		return app.ID, err
	}
	if app.Status == apply.StatusDraft || app.Status == apply.StatusGreeted {
		if err := s.deps.Apps.Transition(ctx, app.ID, apply.StatusApplied, apply.BasisChat, "BOSS 简历已发出"); err != nil {
			return app.ID, err
		}
	}
	return app.ID, s.linkMessages(ctx, in.Thread.Key, app.ID)
}
