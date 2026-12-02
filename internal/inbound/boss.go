package inbound

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/followup"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const (
	maxThreadsPerPoll = 6
	bossLoginBackoff  = 6 * time.Hour
	bossLoginRetryKey = "inbound.boss.login_retry_at"
)

type bossCursor struct {
	LastID    string `json:"last_id"`
	CheckedAt int64  `json:"checked_at"`
}

type pollThread struct {
	boss.Thread
	cursor   bossCursor
	priority int
}

func (s *Service) canPollBoss() bool {
	if s.deps.Boss == nil || browser.ValidateURL(s.deps.BossURL, s.deps.TestMode) != nil {
		return false
	}
	if s.deps.TestMode {
		return browser.PlatformOf(s.deps.BossURL) == "local"
	}
	return browser.PlatformOf(s.deps.BossURL) == "boss"
}

func (s *Service) bossPollDue(ctx context.Context, q *sqlitegen.Queries) (bool, error) {
	hasHistory, err := q.InboundHasRecentBossChat(ctx, s.deps.Now().Add(-14*24*time.Hour).UnixMilli())
	if err != nil || !hasHistory {
		return false, err
	}
	raw, err := q.GetSetting(ctx, bossLoginRetryKey)
	if errors.Is(err, sql.ErrNoRows) {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	var retryAt int64
	if err := json.Unmarshal([]byte(raw), &retryAt); err != nil {
		return false, errors.New("本机 BOSS 登录重试时间无效")
	}
	return s.deps.Now().UnixMilli() >= retryAt, nil
}

func (s *Service) runBoss(ctx context.Context, t tasks.Task) error {
	if !s.canPollBoss() {
		return nil
	}
	var due bool
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		due, err = s.bossPollDue(ctx, sqlitegen.New(tx))
		return err
	})
	if err != nil || !due {
		return err
	}
	if err := s.retrySignals(ctx, "boss"); err != nil && !errors.Is(err, errSignal) {
		return err
	}
	var opts struct {
		CheckReplies bool `json:"check_replies"`
	}
	if t.Params != "" {
		if err := json.Unmarshal([]byte(t.Params), &opts); err != nil {
			return err
		}
	}
	ids, err := s.pollBoss(ctx, opts.CheckReplies)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if errors.Is(err, boss.ErrDailyLimit) {
		// 当天页数已满，后续轮询仍由次日重置的额度控制。
		err = nil
	}
	if errors.Is(err, boss.ErrLoginRequired) {
		until, _ := json.Marshal(s.deps.Now().Add(bossLoginBackoff).UnixMilli())
		err = s.deps.DB.PutSetting(ctx, bossLoginRetryKey, until)
	}
	if errors.Is(err, browser.ErrPaused) || errors.Is(err, browser.ErrOffline) {
		return err
	}
	if ingestErr := s.ingest(ctx, ids); ingestErr != nil && !errors.Is(ingestErr, errSignal) {
		err = errors.Join(err, ingestErr)
	}
	return err
}

func (s *Service) pollBoss(ctx context.Context, force bool) ([]int64, error) {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	if err := s.wait(ctx, ""); err != nil {
		return nil, err
	}
	page, release, err := s.deps.Boss.OpenChat(ctx, s.deps.BossURL)
	if err != nil {
		return nil, err
	}
	defer release()

	if err := s.wait(ctx, ""); err != nil {
		return nil, err
	}
	threads, err := s.deps.Boss.Threads(ctx, page)
	if err != nil {
		return nil, err
	}
	candidates, err := s.pickThreads(ctx, threads)
	if err != nil {
		return nil, err
	}

	var saved []int64
	for _, entry := range candidates[:min(len(candidates), maxThreadsPerPoll)] {
		if err := s.wait(ctx, "boss"); err != nil {
			return saved, err
		}
		if picker, ok := s.deps.Boss.(interface {
			SelectThread(context.Context, browser.Page, string) error
		}); ok {
			if err := picker.SelectThread(ctx, page, entry.Key); err != nil {
				if errors.Is(err, boss.ErrWrongThread) {
					continue
				}
				return saved, err
			}
		}
		chat, err := s.deps.Boss.Read(ctx, page, entry.Key)
		if errors.Is(err, boss.ErrWrongThread) {
			continue
		}
		if err != nil {
			return saved, err
		}
		if chat.ThreadKey != entry.Key || (chat.JobKey != "" && entry.JobKey != "" && chat.JobKey != entry.JobKey) {
			continue
		}
		if chat.JobKey == "" {
			chat.JobKey = entry.JobKey
		}
		if err := s.wait(ctx, ""); err != nil {
			return saved, err
		}
		ids, err := s.saveChat(ctx, chat, entry.Thread)
		if err != nil {
			return saved, err
		}
		saved = append(saved, ids...)
	}
	err = s.checkReplies(ctx, page, force)
	if errors.Is(ctx.Err(), context.DeadlineExceeded) && errors.Is(err, context.DeadlineExceeded) {
		// 用完这次持页时间后归还页面；下轮优先检查尚未读到的会话。
		return saved, nil
	}
	return saved, err
}

func (s *Service) pickThreads(ctx context.Context, threads []boss.Thread) ([]pollThread, error) {
	var candidates []pollThread
	seen := make(map[string]bool)
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		for _, thread := range threads {
			if thread.Key == "" || seen[thread.Key] {
				continue
			}
			seen[thread.Key] = true
			var cursor bossCursor
			raw, err := q.GetSetting(ctx, bossCursorKey(thread.Key))
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			if err == nil && json.Unmarshal([]byte(raw), &cursor) != nil {
				return errors.New("本机聊天收取进度无效")
			}
			priority := 0
			switch {
			case thread.Unread > 0:
				priority = 3
			case thread.LastMessageID != "" && thread.LastMessageID != cursor.LastID:
				priority = 2
			default:
				pending, err := q.InboundBossPendingRead(ctx, thread.Key)
				if err != nil {
					return err
				}
				if pending {
					priority = 1
				} else if cursor.CheckedAt == 0 {
					application, err := bossApplication(ctx, q, thread.JobKey, thread.Key)
					if err != nil {
						return err
					}
					if application.Valid {
						priority = 1
					}
				}
			}
			if priority != 0 {
				candidates = append(candidates, pollThread{Thread: thread, cursor: cursor, priority: priority})
			}
		}
		return nil
	})
	slices.SortStableFunc(candidates, func(a, b pollThread) int {
		if a.priority != b.priority {
			return b.priority - a.priority
		}
		return a.cursorTime().Compare(b.cursorTime())
	})
	return candidates, err
}

func (t pollThread) cursorTime() time.Time { return time.UnixMilli(t.cursor.CheckedAt) }

func bossApplication(ctx context.Context, q *sqlitegen.Queries, job, thread string) (sql.NullInt64, error) {
	if job != "" {
		matches, err := q.InboundBossApplications(ctx, job)
		if err != nil || len(matches) > 1 {
			return sql.NullInt64{}, err
		}
		if len(matches) == 1 {
			return sql.NullInt64{Int64: matches[0], Valid: true}, nil
		}
		return sql.NullInt64{}, nil
	}
	matches, err := q.InboundBossThreadApplications(ctx, thread)
	if err != nil || len(matches) != 1 {
		return sql.NullInt64{}, err
	}
	return sql.NullInt64{Int64: matches[0], Valid: true}, nil
}

var chatRules = []struct {
	flag    string
	pattern *regexp.Regexp
}{
	{followup.FlagAutoReply, regexp.MustCompile(`^\s*(?:[【\[]?自动回复|本消息(?:为|由).{0,12}自动|对方开启了自动回复)`)},
	{followup.FlagGreetingReceipt, regexp.MustCompile(`^\s*(?:打招呼(?:已发送|成功)|已向对方打招呼|招呼(?:已送达|发送成功)|(?:对方)?已读)[。！!]?\s*$`)},
	{followup.FlagResumeRequest, regexp.MustCompile(`(?:请|方便|可以|能否|能不能|麻烦|想|需要|请求).{0,20}(?:发|发送|提供|交换|获取|索要|看|给).{0,12}简历|(?:请求|需要)简历`)},
	{followup.FlagInterviewCard, regexp.MustCompile(`^(?:[【\[])?(?:面试邀约|面试邀请|约面邀请)(?:[】\]]|[：:]|$)`)},
	{followup.FlagContactRequest, regexp.MustCompile(`(?:请|方便|可以|能否|能不能|能|麻烦|想|请求|需要|可否).{0,15}(?:微信|联系方式|手机号|电话号码)|(?:留|交换|添加|给我|发我|发下).{0,8}(?:微信|联系方式|手机号|电话号码|电话)|(?:微信|手机号|电话号码).{0,6}(?:是|多少)[？?]`)},
}

func chatFlags(row boss.Message, signal boss.MessageSignal) []string {
	flags := []string{}
	if row.Direction == "out" {
		if signal.PeerRead {
			flags = append(flags, followup.FlagPeerRead)
		}
		return flags
	}
	for _, rule := range chatRules {
		if signal.Kind == rule.flag || rule.pattern.MatchString(row.Text) {
			flags = append(flags, rule.flag)
		}
	}
	return flags
}

func (s *Service) saveChat(ctx context.Context, chat boss.Chat, thread boss.Thread) ([]int64, error) {
	var ids []int64
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		application, err := bossApplication(ctx, q, chat.JobKey, chat.ThreadKey)
		if err != nil {
			return nil, err
		}
		changes := []store.Change{}
		now := s.deps.Now().UnixMilli()
		for _, row := range chat.Messages {
			flags := chatFlags(row, chat.Signals[row.ID])
			direction := row.Direction
			if direction == "system" {
				if len(flags) == 0 {
					continue
				}
				direction = "in"
			}
			if row.ID == "" || (direction != "in" && direction != "out") {
				continue
			}
			source := stringOrNull(fmt.Sprintf("boss:%s:%s", url.QueryEscape(chat.ThreadKey), url.QueryEscape(row.ID)))
			key := stringOrNull("id:" + row.ID)
			rawFlags, _ := json.Marshal(flags)
			sender := sql.NullString{}
			if row.Direction == "in" {
				sender = stringOrNull(thread.Label)
			}
			id, err := q.InboundBossMessageByKey(ctx, sqlitegen.InboundBossMessageByKeyParams{
				SourceKey: source, BossKey: key, ThreadKey: chat.ThreadKey, Direction: direction,
			})
			switch {
			case errors.Is(err, sql.ErrNoRows):
				when := row.Time
				if when <= 0 {
					when = now
				}
				// 兼容第 9 步聊天回读对原消息编号的去重。
				parsed, _ := json.Marshal(map[string]string{"boss_key": key.String, "kind": row.Kind})
				id, err = q.InboundInsertMessage(ctx, sqlitegen.InboundInsertMessageParams{
					Channel: "boss", ThreadKey: chat.ThreadKey, Direction: direction, ApplicationID: application,
					Body: row.Text, Parsed: stringOrNull(string(parsed)), Sender: sender, Flags: string(rawFlags),
					ReceivedAt: when, CreatedAt: now, SourceKey: source,
				})
			case err == nil:
				id, err = q.InboundUpdateBossMessage(ctx, sqlitegen.InboundUpdateBossMessageParams{
					ID: id, SourceKey: source, Sender: sender, ApplicationID: application, Flags: string(rawFlags),
				})
			}
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return nil, err
			}
			changes = append(changes, store.Change{Table: "messages", ID: id})
			if direction == "in" {
				ids = append(ids, id)
			}
		}
		raw, _ := json.Marshal(bossCursor{LastID: thread.LastMessageID, CheckedAt: now})
		_, err = q.PutSetting(ctx, sqlitegen.PutSettingParams{
			Key: bossCursorKey(chat.ThreadKey), Value: string(raw), UpdatedAt: now,
		})
		return changes, err
	})
	if err != nil {
		return nil, err
	}
	return ids, nil
}

func bossCursorKey(thread string) string {
	return "inbound.boss.cursor:" + url.QueryEscape(strings.TrimSpace(thread))
}
