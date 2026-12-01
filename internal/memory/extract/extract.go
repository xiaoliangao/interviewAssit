// Package extract 把当前分支上的用户原话整理成候选记忆。
package extract

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sync"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/memory"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const quietFor = 10 * time.Minute

type Deps struct {
	DB         *store.DB
	Queue      *tasks.Queue
	Caller     llmcall.Caller
	Store      memory.Store
	Transcript memory.Transcript
	Now        func() time.Time
	Fault      func(point string, task tasks.Task) error
	Log        func(ctx context.Context, traceID string, level slog.Level, message string) error
}

type Extractor struct {
	deps Deps
	// 重叠范围可能同时租到，只有同一对话需要串行。
	running sync.Map
}

var _ memory.Extractor = (*Extractor)(nil)

func New(deps Deps) (*Extractor, error) {
	if deps.DB == nil || deps.Queue == nil || deps.Caller == nil || deps.Store == nil || deps.Transcript == nil {
		return nil, errors.New("记忆抽取需要数据库、任务队列、模型调用、记忆库和对话记录")
	}
	if deps.Now == nil {
		deps.Now = time.Now
	}
	return &Extractor{deps: deps}, nil
}

func (e *Extractor) Register() {
	e.deps.Queue.Register(memory.TaskExtract, e.run)
}

type params struct {
	ConversationID int64 `json:"conversation_id"`
	Start          int64 `json:"start"`
	End            int64 `json:"end"`
	Immediate      bool  `json:"immediate"`
}

func (e *Extractor) Schedule(ctx context.Context, conversationID int64, runAt time.Time) error {
	cursor, err := e.cursor(ctx, conversationID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	page, err := e.deps.Transcript.UserItems(ctx, conversationID, cursor)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil || len(page.Items) == 0 {
		return err
	}
	now := e.deps.Now()
	if runAt.IsZero() {
		runAt = now
	}
	p := params{
		ConversationID: conversationID, Start: cursor + 1, End: page.Items[len(page.Items)-1].ID,
		Immediate: !runAt.After(now),
	}
	return e.enqueue(ctx, p, runAt, "")
}

func (e *Extractor) enqueue(ctx context.Context, p params, runAt time.Time, traceID string) error {
	body, err := json.Marshal(p)
	if err != nil {
		return err
	}
	spec := tasks.Spec{
		Kind: memory.TaskExtract, Params: body, RunAt: runAt, TraceID: traceID,
		IdempotencyKey: fmt.Sprintf("%s:%d:%d-%d", memory.TaskExtract, p.ConversationID, p.Start, p.End),
	}
	return e.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		// 删除对话后，已经读过记录的调度回调不能重新加入任务。
		if _, err := q.ExtractCursor(ctx, p.ConversationID); errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		} else if err != nil {
			return nil, err
		}
		task, err := e.deps.Queue.EnqueueTx(ctx, tx, spec)
		if err != nil {
			return nil, err
		}
		if p.Immediate {
			// 压缩和静默计时共用幂等键，压缩时提前已排队的范围。
			_, err = q.PromoteExtractTask(ctx, sqlitegen.PromoteExtractTaskParams{
				ID: task.ID, Params: string(body), RunAt: runAt.UnixMilli(), NowMs: e.deps.Now().UnixMilli(),
			})
		}
		return []store.Change{{Table: "tasks", ID: task.ID}}, err
	})
}

func (e *Extractor) run(ctx context.Context, task tasks.Task) error {
	var p params
	if err := json.Unmarshal([]byte(task.Params), &p); err != nil || p.ConversationID <= 0 || p.Start <= 0 || p.End < p.Start {
		return errors.New("记忆抽取任务的范围无效")
	}
	for {
		done := make(chan struct{})
		running, busy := e.running.LoadOrStore(p.ConversationID, done)
		if !busy {
			defer func() {
				e.running.Delete(p.ConversationID)
				close(done)
			}()
			break
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-running.(chan struct{}):
		}
	}

	// 模型返回前范围被放下时，从原游标重读一次。
	for range 2 {
		err := e.process(ctx, task, p)
		if !errors.Is(err, errTranscriptChanged) {
			return err
		}
	}
	return errTranscriptChanged
}

var errTranscriptChanged = errors.New("抽取期间对话的分支或记忆选项已改变")

func (e *Extractor) process(ctx context.Context, task tasks.Task, p params) error {
	cursor, err := e.cursor(ctx, p.ConversationID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := e.retireOffBranch(ctx, p.ConversationID); err != nil {
		return err
	}
	if cursor >= p.End {
		return nil
	}
	page, err := e.deps.Transcript.UserItems(ctx, p.ConversationID, cursor)
	if err != nil {
		return err
	}
	if page.Excluded {
		return e.advance(ctx, p)
	}
	if !p.Immediate && len(page.Items) > 0 {
		last := page.Items[len(page.Items)-1]
		resumeAt := last.At.Add(quietFor)
		if last.ID > p.End && resumeAt.After(e.deps.Now()) {
			return e.enqueue(ctx, params{ConversationID: p.ConversationID, Start: cursor + 1, End: last.ID}, resumeAt, task.TraceID)
		}
	}

	items := through(page.Items, p.End)
	if len(items) == 0 {
		return e.advance(ctx, p)
	}
	check := func() error {
		current, err := e.deps.Transcript.UserItems(ctx, p.ConversationID, cursor)
		if err != nil {
			return err
		}
		if current.Excluded || !slices.Equal(items, through(current.Items, p.End)) {
			return errTranscriptChanged
		}
		return nil
	}

	call := modelCall{conversationID: p.ConversationID, taskID: task.ID, traceID: task.TraceID}
	facts, err := e.extractFacts(ctx, call, items)
	if err != nil {
		return queueModelError(err)
	}
	if len(facts) > 0 {
		if err := e.compareAndWrite(ctx, call, task, facts, check); err != nil {
			return err
		}
	}
	if err := check(); err != nil {
		return err
	}
	return e.advance(ctx, p)
}

func through(items []memory.TranscriptItem, end int64) []memory.TranscriptItem {
	for i, item := range items {
		if item.ID > end {
			return items[:i]
		}
	}
	return items
}

func (e *Extractor) cursor(ctx context.Context, conversationID int64) (int64, error) {
	var cursor sql.NullInt64
	err := e.read(ctx, func(q *sqlitegen.Queries) error {
		var err error
		cursor, err = q.ExtractCursor(ctx, conversationID)
		return err
	})
	return cursor.Int64, err
}

func (e *Extractor) advance(ctx context.Context, p params) error {
	return e.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		n, err := sqlitegen.New(tx).AdvanceExtractCursor(ctx, sqlitegen.AdvanceExtractCursorParams{
			ConversationID: p.ConversationID, EndID: sql.NullInt64{Int64: p.End, Valid: true},
		})
		if err != nil || n == 0 {
			return nil, err
		}
		return []store.Change{{Table: "conversations", ID: p.ConversationID}}, nil
	})
}

func (e *Extractor) read(ctx context.Context, fn func(*sqlitegen.Queries) error) error {
	return e.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		return fn(sqlitegen.New(tx))
	})
}
