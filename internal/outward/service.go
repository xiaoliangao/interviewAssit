package outward

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"sync"
	"time"

	"cv/internal/browser"
	"cv/internal/core/proposals"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

type Deps struct {
	DB        *store.DB
	Queue     *tasks.Queue
	Proposals proposals.Creator
	Now       func() time.Time
	Fault     func(point string) error
	Log       func(context.Context, string, slog.Level, string) error
}

type Service struct {
	db        *store.DB
	queue     *tasks.Queue
	proposals proposals.Creator
	now       func() time.Time
	fault     func(string) error
	log       func(context.Context, string, slog.Level, string) error

	cardMu sync.Mutex
}

var _ Ledger = (*Service)(nil)

func New(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	s := &Service{db: deps.DB, queue: deps.Queue, proposals: deps.Proposals, now: deps.Now, fault: deps.Fault, log: deps.Log}
	if s.queue != nil {
		s.queue.ObserveCompletion(s.Recover)
	}
	return s
}

func (s *Service) Reserve(ctx context.Context, in Intent) (Action, error) {
	target, key, err := intentKey(in)
	if err != nil {
		return Action{}, err
	}
	if len(in.Payload) > 0 && !json.Valid(in.Payload) {
		return Action{}, errors.New("对外动作参数须为有效 JSON")
	}
	var row sqlitegen.OutwardAction
	err = s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		queries := sqlitegen.New(tx)
		id, err := queries.ReserveProposalAction(ctx, sqlitegen.ReserveProposalActionParams{
			Kind: string(in.Kind), TargetRef: target, DedupeKey: key, TraceID: in.TraceID,
			PayloadHash: fmt.Sprintf("%x", sha256.Sum256(in.Payload)), ProposalID: optionalID(in.ProposalID), NowMs: s.now().UnixMilli(),
		})
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrDuplicate
		}
		if err != nil {
			return nil, err
		}
		row, err = queries.OutwardActionByID(ctx, id)
		return []store.Change{actionChange(id)}, err
	})
	return asAction(row), err
}

func intentKey(in Intent) (target, key string, err error) {
	target = strings.TrimSpace(in.TargetRef)
	if target == "" {
		return "", "", errors.New("缺少对外动作对象")
	}
	if number, ok := strings.CutPrefix(target, "jobs/"); ok {
		if id, err := strconv.ParseInt(number, 10, 64); err == nil && id > 0 {
			target = fmt.Sprintf("jobs/%d", id)
		}
	}
	switch in.Kind {
	case Greet, Apply:
		return target, target, nil
	case SendResume:
		var input struct {
			ResumeVersionID int64 `json:"resume_version_id"`
		}
		if len(in.Payload) != 0 && json.Unmarshal(in.Payload, &input) != nil {
			return "", "", errors.New("发简历参数无效")
		}
		if input.ResumeVersionID == 0 {
			if suffix, ok := strings.CutPrefix(in.DedupeKey, target+":"); ok {
				input.ResumeVersionID, _ = strconv.ParseInt(suffix, 10, 64)
			}
		}
		if input.ResumeVersionID <= 0 {
			return "", "", errors.New("缺少简历版本编号")
		}
		key = fmt.Sprintf("%s:%d", target, input.ResumeVersionID)
		if in.DedupeKey != "" && in.DedupeKey != key {
			return "", "", errors.New("发简历去重键和对象或版本不匹配")
		}
		return target, key, nil
	case Chat:
		rest, prefixed := strings.CutPrefix(in.DedupeKey, "proposal:")
		card, index, ok := strings.Cut(rest, ":")
		id, cardErr := strconv.ParseInt(card, 10, 64)
		item, indexErr := strconv.ParseInt(index, 10, 64)
		if !prefixed || !ok || cardErr != nil || indexErr != nil || id <= 0 || item < 0 || (in.ProposalID != 0 && in.ProposalID != id) {
			return "", "", errors.New("聊天去重键需要卡片编号和条目下标")
		}
		return target, fmt.Sprintf("proposal:%d:%d", id, item), nil
	default:
		return "", "", errors.New("对外动作种类无效")
	}
}

func (s *Service) Run(ctx context.Context, actionID int64, task tasks.Task, act Act, verify Verify) (Action, error) {
	if act == nil || verify == nil {
		return Action{}, errors.New("对外动作需要点击和回读函数")
	}
	action, err := s.claim(ctx, actionID, task.ID)
	if err != nil {
		return action, err
	}
	if err := s.interrupt(FaultAfterIntent); err != nil {
		return action, err
	}
	s.logState(ctx, action)

	err = act(ctx, action)
	// 上下文取消时也要写下已知结果，避免重启把明确没点或已点当成可重试。
	recordCtx := context.WithoutCancel(ctx)
	switch {
	case errors.Is(err, browser.ErrNotClicked):
		action, writeErr := s.transition(recordCtx, action, Failed, nil)
		return action, errors.Join(err, writeErr)
	case err != nil:
		return s.markUnknown(recordCtx, action, err)
	}
	action, err = s.transition(recordCtx, action, Clicked, nil)
	if err != nil {
		return action, err
	}
	if err := s.interrupt(FaultAfterClick); err != nil {
		return action, err
	}
	receipt, confirmed, err := verify(ctx, action)
	if err != nil || !confirmed || (len(receipt) > 0 && !json.Valid(receipt)) {
		return s.markUnknown(recordCtx, action, err)
	}
	return s.transition(recordCtx, action, Confirmed, receipt)
}

func (s *Service) interrupt(point string) error {
	if s.fault == nil {
		return nil
	}
	if err := s.fault(point); err != nil {
		return &tasks.LeaseInterrupted{Cause: err}
	}
	return nil
}

func (s *Service) claim(ctx context.Context, actionID, taskID int64) (Action, error) {
	var row sqlitegen.OutwardAction
	err := s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		var err error
		row, err = sqlitegen.New(tx).ClaimOutwardAction(ctx, sqlitegen.ClaimOutwardActionParams{
			ID: actionID, TaskID: optionalID(taskID), NowMs: s.now().UnixMilli(),
		})
		if errors.Is(err, sql.ErrNoRows) {
			err = ErrNotRunnable
		}
		return []store.Change{actionChange(actionID)}, err
	})
	return asAction(row), err
}

func (s *Service) transition(ctx context.Context, prev Action, state State, receipt json.RawMessage) (Action, error) {
	var action Action
	err := s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		queries := sqlitegen.New(tx)
		var err error
		action, err = s.transitionTx(ctx, queries, prev.ID, prev.State, state, receipt)
		if err != nil {
			return nil, err
		}
		changes := []store.Change{actionChange(action.ID)}
		if state == Unknown {
			count, err := queries.WaitForOutwardReview(ctx, sqlitegen.WaitForOutwardReviewParams{
				ID: action.TaskID, NowMs: s.now().UnixMilli(),
				LastError: sql.NullString{String: ErrUnknownOutcome.Error(), Valid: true},
			})
			if count != 0 {
				changes = append(changes, store.Change{Table: "tasks", ID: action.TaskID})
			}
			return changes, err
		}
		return changes, nil
	})
	if err != nil {
		return prev, err
	}
	s.logState(ctx, action)
	return action, nil
}

func (s *Service) markUnknown(ctx context.Context, prev Action, cause error) (Action, error) {
	var blocked *browser.BlockedError
	var structure *browser.StructureError
	var signal error
	switch {
	case errors.As(cause, &blocked):
		signal = blocked
	case errors.As(cause, &structure):
		signal = structure
	case errors.Is(cause, browser.ErrOffline):
		signal = browser.ErrOffline
	}
	action, err := s.transition(ctx, prev, Unknown, nil)
	if err != nil {
		return action, errors.Join(ErrUnknownOutcome, signal, err)
	}
	s.cardMu.Lock()
	defer s.cardMu.Unlock()
	return action, errors.Join(ErrUnknownOutcome, signal, s.makeUnknownCards(ctx, action.ID))
}

func (s *Service) transitionTx(ctx context.Context, queries *sqlitegen.Queries, id int64, from, to State, receipt json.RawMessage) (Action, error) {
	row, err := queries.TransitionOutwardAction(ctx, sqlitegen.TransitionOutwardActionParams{
		ID: id, FromState: string(from), State: string(to), NowMs: s.now().UnixMilli(),
		Receipt: sql.NullString{String: string(receipt), Valid: len(receipt) != 0},
	})
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotRunnable
	}
	return asAction(row), err
}

func (s *Service) Get(ctx context.Context, id int64) (Action, error) {
	var row sqlitegen.OutwardAction
	err := s.db.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		row, err = sqlitegen.New(tx).OutwardActionByID(ctx, id)
		return err
	})
	return asAction(row), err
}

func (s *Service) Resolve(ctx context.Context, actionID int64, sent bool) (Action, error) {
	var action Action
	err := s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		var changes []store.Change
		var err error
		action, changes, err = s.resolveTx(ctx, tx, actionID, sent)
		return changes, err
	})
	if err == nil {
		s.logState(ctx, action)
	}
	return action, err
}

func (s *Service) resolveTx(ctx context.Context, tx *sql.Tx, actionID int64, sent bool) (Action, []store.Change, error) {
	state := Canceled
	if sent {
		state = Confirmed
	}
	queries := sqlitegen.New(tx)
	action, err := s.transitionTx(ctx, queries, actionID, Unknown, state, nil)
	if err != nil {
		return Action{}, nil, err
	}
	changes := []store.Change{actionChange(action.ID)}
	if action.TaskID != 0 {
		count, err := queries.CancelReviewedOutwardTask(ctx, sqlitegen.CancelReviewedOutwardTaskParams{
			ID: action.TaskID, NowMs: s.now().UnixMilli(),
		})
		if err != nil {
			return Action{}, nil, err
		}
		if count != 0 {
			changes = append(changes, store.Change{Table: "tasks", ID: action.TaskID})
		}
	}
	return action, changes, nil
}

func (s *Service) logState(ctx context.Context, action Action) {
	if s.log != nil {
		// 翻查日志只需要编号和状态，目标、回执和页面错误留在本地业务层。
		_ = s.log(ctx, action.TraceID, slog.LevelInfo, fmt.Sprintf("对外动作 #%d %s", action.ID, action.State))
	}
}

func optionalID(id int64) sql.NullInt64 {
	return sql.NullInt64{Int64: id, Valid: id != 0}
}

func actionChange(id int64) store.Change {
	return store.Change{Table: "outward_actions", ID: id}
}

func asAction(row sqlitegen.OutwardAction) Action {
	return Action{
		ID: row.ID, Kind: Kind(row.Kind), TargetRef: row.TargetRef, DedupeKey: row.DedupeKey,
		PayloadHash: row.PayloadHash, ProposalID: row.ProposalID.Int64, TaskID: row.TaskID.Int64,
		State: State(row.State), Receipt: json.RawMessage(row.Receipt.String), TraceID: row.TraceID,
		CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
	}
}
