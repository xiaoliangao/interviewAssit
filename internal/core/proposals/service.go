package proposals

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

var (
	ErrNotPending   = errors.New("卡片已处理")
	ErrCardChanged  = errors.New("卡片已更新，请重新打开后确认")
	ErrSystemCard   = errors.New("请在设置中处理这张系统卡片")
	ErrUnregistered = errors.New("此类卡片尚未接入处理")
	ErrExpired      = errors.New("卡片已过期")
)

type Deps struct {
	Log     *slog.Logger
	DB      *store.DB
	Queue   *tasks.Queue
	Now     func() time.Time
	Decided DecidedFunc
}

type Service struct {
	log     *slog.Logger
	db      *store.DB
	queue   *tasks.Queue
	now     func() time.Time
	decided DecidedFunc

	mu       sync.RWMutex
	handlers map[string]Handler
}

var _ Creator = (*Service)(nil)

func New(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	return &Service{
		log: deps.Log, db: deps.DB, queue: deps.Queue, now: deps.Now, decided: deps.Decided,
		handlers: make(map[string]Handler),
	}
}

// 助手要先有卡片服务才能提议，队列启动前接回决策结果。
func (s *Service) SetDecided(decided DecidedFunc) { s.decided = decided }

type Proposal struct {
	ID        int64  `json:"id"`
	Kind      string `json:"kind"`
	Title     string `json:"title"`
	Status    string `json:"status"`
	Items     []Item `json:"items"`
	Source    Source `json:"source"`
	SourceID  int64  `json:"source_id,omitempty"`
	ExpiresAt *int64 `json:"expires_at"`
	DecidedAt *int64 `json:"decided_at"`
	CreatedAt int64  `json:"created_at"`
	UpdatedAt int64  `json:"updated_at"`
}

type Item struct {
	Summary         string          `json:"summary"`
	Payload         json.RawMessage `json:"payload"`
	Target          string          `json:"target,omitempty"`
	TargetUpdatedAt int64           `json:"target_updated_at"`
	Checked         bool            `json:"checked"`
	Edited          bool            `json:"edited"`
	Result          *ItemResult     `json:"result,omitempty"`

	// 不存不发：执行时 execute 在套用你的修改之前填好。Check 用原内容核对你改了哪些字段，
	// Execute 用卡片编号把写出的记录（如日程的来源）连回这张卡片。
	OriginalPayload json.RawMessage `json:"-"`
	ProposalID      int64           `json:"-"`
}

type ItemResult struct {
	Status          string `json:"status"`
	Message         string `json:"message,omitempty"`
	ScheduleID      int64  `json:"schedule_id,omitempty"`
	OutwardActionID int64  `json:"outward_action_id,omitempty"`
}

type storedItems struct {
	DedupeKey string `json:"dedupe_key,omitempty"`
	Items     []Item `json:"items"`
}

func decodeProposal(row sqlitegen.Proposal) (Proposal, storedItems, error) {
	var items storedItems
	if strings.HasPrefix(strings.TrimSpace(row.Items), "[") {
		// 旧库的条目没有勾选字段时，默认选中。
		var legacy []struct {
			Item
			Checked *bool `json:"checked"`
		}
		if err := json.Unmarshal([]byte(row.Items), &legacy); err != nil {
			return Proposal{}, storedItems{}, err
		}
		items.Items = make([]Item, 0, len(legacy))
		for _, item := range legacy {
			item.Item.Checked = item.Checked == nil || *item.Checked
			items.Items = append(items.Items, item.Item)
		}
	} else if err := json.Unmarshal([]byte(row.Items), &items); err != nil {
		return Proposal{}, storedItems{}, err
	}
	if items.Items == nil {
		items.Items = []Item{}
	}
	card := Proposal{
		ID: row.ID, Kind: row.Kind, Title: row.Title, Status: row.Status, Items: items.Items,
		Source: Source(row.Source), SourceID: row.SourceID.Int64, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
	}
	if row.ExpiresAt.Valid {
		card.ExpiresAt = &row.ExpiresAt.Int64
	}
	if row.DecidedAt.Valid {
		card.DecidedAt = &row.DecidedAt.Int64
	}
	return card, items, nil
}

func (s *Service) Create(ctx context.Context, d Draft) (int64, error) {
	raw, err := prepareDraft(d)
	if err != nil {
		return 0, err
	}
	var id int64
	var expired []Proposal
	err = s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		now := s.now()
		expiresAt := s.expiration(d, now)
		var changes []store.Change
		if d.DedupeKey != "" {
			old, err := q.PendingProposalByKey(ctx, d.DedupeKey)
			switch {
			case err == nil:
				card, saved, err := decodeProposal(old)
				if err != nil {
					return nil, err
				}
				due, err := isExpired(ctx, q, card, now.UnixMilli())
				if err != nil {
					return nil, err
				}
				if !due {
					if old.Kind != d.Kind {
						return nil, errors.New("该去重键已有不同种类的待处理卡片")
					}
					row, err := q.RefreshPendingProposal(ctx, sqlitegen.RefreshPendingProposalParams{
						ID: old.ID, Title: d.Title, Items: raw, ExpiresAt: expiresAt,
						NowMs: max(old.UpdatedAt+1, now.UnixMilli()),
					})
					id = row.ID
					return []store.Change{proposalChange(id)}, err
				}
				card, err = finish(ctx, q, card, saved, "expired", now.UnixMilli())
				if err != nil {
					return nil, err
				}
				expired = append(expired, card)
				changes = append(changes, proposalChange(card.ID))
			case !errors.Is(err, sql.ErrNoRows):
				return nil, err
			}
		}
		row, err := insertDraft(ctx, q, d, raw, expiresAt, now)
		id = row.ID
		return append(changes, proposalChange(id)), err
	})
	if err != nil {
		return 0, err
	}
	return id, s.notifyAll(ctx, expired)
}

func prepareDraft(d Draft) (string, error) {
	if strings.TrimSpace(d.Kind) == "" || strings.TrimSpace(d.Title) == "" {
		return "", errors.New("确认卡片需要种类和标题")
	}
	switch d.Source {
	case FromConversation, FromTask:
		if d.SourceID <= 0 {
			return "", errors.New("确认卡片需要来源编号")
		}
	case FromSystem:
	default:
		return "", errors.New("确认卡片来源无效")
	}
	items := storedItems{DedupeKey: d.DedupeKey, Items: make([]Item, 0, len(d.Items))}
	for _, item := range d.Items {
		if len(item.Payload) == 0 {
			item.Payload = json.RawMessage("null")
		}
		items.Items = append(items.Items, Item{
			Summary: item.Summary, Payload: item.Payload, Checked: true,
			Target: item.Target, TargetUpdatedAt: item.TargetUpdatedAt,
		})
	}
	if len(items.Items) == 0 && !isSystem(d.Kind, d.Source) {
		return "", errors.New("确认卡片需要至少一个条目")
	}
	raw, err := json.Marshal(items)
	if err != nil {
		return "", fmt.Errorf("确认卡片条目无效：%w", err)
	}
	return string(raw), nil
}

func insertDraft(ctx context.Context, q *sqlitegen.Queries, d Draft, raw string, expiresAt sql.NullInt64, now time.Time) (sqlitegen.Proposal, error) {
	return q.InsertProposal(ctx, sqlitegen.InsertProposalParams{
		Kind: d.Kind, Title: d.Title, Items: raw, Source: string(d.Source),
		SourceID: sql.NullInt64{Int64: d.SourceID, Valid: d.SourceID != 0}, ExpiresAt: expiresAt, NowMs: now.UnixMilli(),
	})
}

// CreateTaskTx 用于业务行与确认卡片必须一起提交、业务行本身已记录出卡版本的任务。
func (s *Service) CreateTaskTx(ctx context.Context, tx *sql.Tx, d Draft) (int64, error) {
	if d.Source != FromTask || d.DedupeKey != "" {
		return 0, errors.New("事务内出卡须由任务按业务记录去重")
	}
	raw, err := prepareDraft(d)
	if err != nil {
		return 0, err
	}
	now := s.now()
	row, err := insertDraft(ctx, sqlitegen.New(tx), d, raw, s.expiration(d, now), now)
	return row.ID, err
}

func (s *Service) Get(ctx context.Context, id int64) (Proposal, error) {
	var card Proposal
	err := s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		row, err := sqlitegen.New(tx).ProposalByID(ctx, id)
		if err != nil {
			return nil, err
		}
		card, _, err = decodeProposal(row)
		return nil, err
	})
	return card, err
}

func (s *Service) ListPending(ctx context.Context) ([]Proposal, error) {
	cards := []Proposal{}
	err := s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		rows, err := sqlitegen.New(tx).ListPendingProposals(ctx)
		if err != nil {
			return nil, err
		}
		for _, row := range rows {
			card, _, err := decodeProposal(row)
			if err != nil {
				return nil, err
			}
			cards = append(cards, card)
		}
		return nil, nil
	})
	return cards, err
}

func (s *Service) Withdraw(ctx context.Context, dedupeKey string) error {
	if dedupeKey == "" {
		return nil
	}
	return s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		row, err := q.PendingProposalByKey(ctx, dedupeKey)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		if !isSystem(row.Kind, Source(row.Source)) {
			return nil, errors.New("只能通过去重键撤下系统卡片")
		}
		card, saved, err := decodeProposal(row)
		if err != nil {
			return nil, err
		}
		_, err = finish(ctx, q, card, saved, "done", s.now().UnixMilli())
		return []store.Change{proposalChange(row.ID)}, err
	})
}

func isSystem(kind string, source Source) bool {
	return source == FromSystem || strings.HasPrefix(kind, "system.")
}

func proposalChange(id int64) store.Change {
	return store.Change{Table: "proposals", ID: id}
}
