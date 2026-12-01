// Package offers 整理有原文依据的 Offer，并在用户确认后执行收尾。
package offers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/followup"
	"cv/internal/outward"
	"cv/internal/store"
	"cv/internal/tasks"
)

const (
	ExtractTask = "offers.extract"
	PlanTask    = "offers.plan_closeout"
	CloseTask   = "offers.closeout"
	CardClose   = "offers.closeout"
)

// Boss 由宿主接入已登录的聊天页。Read 必须读取指定会话。
type Boss interface {
	OpenChat(context.Context, string) (browser.Page, func(), error)
	Read(context.Context, browser.Page, string) (boss.Chat, error)
	Stage(context.Context, browser.Page, boss.Chat, boss.Content) error
	Send(context.Context, browser.Page, boss.Chat, boss.Content, outward.Action) error
}

type Deps struct {
	DB        *store.DB
	Queue     *tasks.Queue
	Caller    llmcall.Caller
	Proposals proposals.Creator
	Outward   outward.Ledger
	Boss      Boss
	Apps      apply.Applications
	Agenda    followup.Agenda
	Stoppers  []followup.Stopper
	Now       func() time.Time
	Log       *slog.Logger
}

type Service struct {
	deps Deps
	// 日程由另一个服务写入，串行同步同一进程内的截止时间和收尾。
	mu     sync.Mutex
	chatMu sync.Mutex
}

var _ followup.Offers = (*Service)(nil)

func New(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	s := &Service{deps: deps}
	if deps.Queue != nil {
		deps.Queue.RegisterWith(ExtractTask, s.extractTask, tasks.TaskOptions{Network: true})
		deps.Queue.Register(PlanTask, s.planCloseout)
		deps.Queue.Register(CloseTask, s.runCloseout)
		deps.Queue.RegisterWith(ChatTask, s.sendChat, tasks.TaskOptions{Network: true})
	}
	return s
}

func nullID(id int64) sql.NullInt64 { return sql.NullInt64{Int64: id, Valid: id != 0} }

func appendChanges(changes []store.Change, table string, ids []int64) []store.Change {
	for _, id := range ids {
		changes = append(changes, store.Change{Table: table, ID: id})
	}
	return changes
}

func parseRaw[T any](raw string, out *T) error {
	if err := json.Unmarshal([]byte(raw), out); err != nil {
		return errors.New("Offer 数据格式无效")
	}
	return nil
}

func encode(v any) (json.RawMessage, error) {
	raw, err := json.Marshal(v)
	if err != nil {
		return nil, fmt.Errorf("保存 Offer 数据失败：%w", err)
	}
	return raw, nil
}
