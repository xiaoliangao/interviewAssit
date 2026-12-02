package progress

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"time"

	"cv/internal/followup"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const shieldKey = "shield.state"

type persistedShield struct {
	State      followup.ShieldState `json:"state"`
	AgendaID   int64                `json:"agenda_id,omitempty"`
	AgendaEnd  int64                `json:"agenda_end,omitempty"`
	Extended   bool                 `json:"extended,omitempty"`
	Suppressed map[string]int64     `json:"suppressed,omitempty"`
}

type shieldAction struct {
	start time.Time
	extra time.Duration
	end   bool
}

func (s *Service) State(ctx context.Context) (followup.ShieldState, error) {
	return s.updateShield(ctx, shieldAction{})
}

func (s *Service) TickShield(ctx context.Context) error {
	_, err := s.State(ctx)
	return err
}

func (s *Service) Start(ctx context.Context, until time.Time) error {
	if until.IsZero() {
		return errors.New("手动开启护盾需要结束时间")
	}
	_, err := s.updateShield(ctx, shieldAction{start: until})
	return err
}

func (s *Service) Extend(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return errors.New("请提供护盾延长时长")
	}
	_, err := s.updateShield(ctx, shieldAction{extra: d})
	return err
}

func (s *Service) End(ctx context.Context) error {
	_, err := s.updateShield(ctx, shieldAction{end: true})
	return err
}

func (s *Service) OnChange(fn func(followup.ShieldState)) func() {
	if fn == nil {
		return func() {}
	}
	s.shieldMu.Lock()
	s.shieldNext++
	id := s.shieldNext
	s.shieldListeners[id] = fn
	s.shieldMu.Unlock()
	return func() {
		s.shieldMu.Lock()
		delete(s.shieldListeners, id)
		s.shieldMu.Unlock()
	}
}

func (s *Service) emitShield() {
	for {
		s.shieldMu.Lock()
		if len(s.shieldEvents) == 0 {
			s.shieldEmitting = false
			s.shieldMu.Unlock()
			return
		}
		event := s.shieldEvents[0]
		s.shieldEvents = s.shieldEvents[1:]
		listeners := make([]func(followup.ShieldState), 0, len(s.shieldListeners))
		for _, fn := range s.shieldListeners {
			listeners = append(listeners, fn)
		}
		s.shieldMu.Unlock()
		for _, fn := range listeners {
			fn(event)
		}
	}
}

func shieldWindow(row sqlitegen.ProgressShieldAgendaRow) string {
	return keyFor(strconv.FormatInt(row.ID, 10)+":", row.StartsAt)
}

func reconcileShield(saved *persistedShield, rows []sqlitegen.ProgressShieldAgendaRow, now int64, extendedEligible bool) {
	current := saved.State
	if current.On && current.Until > now {
		if current.Manual {
			return
		}
		if saved.Extended && now >= saved.AgendaEnd && extendedEligible {
			return
		}
		for _, row := range rows {
			if row.ID == saved.AgendaID && current.StartsAt == row.StartsAt {
				saved.AgendaEnd = row.EndsAt.Int64
				current.Title = row.Title
				if !saved.Extended {
					current.Until = saved.AgendaEnd
				}
				saved.State = current
				return
			}
		}
	}
	saved.clear()
	for _, row := range rows {
		if saved.Suppressed[shieldWindow(row)] > now {
			continue
		}
		saved.AgendaID, saved.AgendaEnd = row.ID, row.EndsAt.Int64
		saved.State = followup.ShieldState{
			On: true, Title: row.Title, StartsAt: row.StartsAt, Until: row.EndsAt.Int64,
			InterviewID: store.Int64Ptr(row.InterviewID), Real: row.InterviewKind.String == "real",
		}
		return
	}
}

func (saved *persistedShield) clear() {
	saved.State = followup.ShieldState{}
	saved.AgendaID, saved.AgendaEnd = 0, 0
	saved.Extended = false
}

func sameShield(a, b followup.ShieldState) bool {
	return a.On == b.On && a.Manual == b.Manual && a.Title == b.Title && a.StartsAt == b.StartsAt && a.Until == b.Until &&
		a.Real == b.Real && store.NullInt64(a.InterviewID) == store.NullInt64(b.InterviewID)
}

func (s *Service) updateShield(ctx context.Context, action shieldAction) (followup.ShieldState, error) {
	s.shieldMu.Lock()
	var before, after persistedShield
	var changed bool
	evaluate := func(tx *sql.Tx) error {
		after = persistedShield{}
		changed = false
		q := sqlitegen.New(tx)
		if err := store.ReadSetting(ctx, q, shieldKey, &after); err != nil {
			return err
		}
		before = after
		now := s.deps.Now().UnixMilli()
		rows, err := q.ProgressShieldAgenda(ctx, store.Int64Value(now))
		if err != nil {
			return err
		}
		suppressChanged := false
		for key, expires := range after.Suppressed {
			if expires <= now {
				delete(after.Suppressed, key)
				suppressChanged = true
			}
		}
		if action.end {
			// 手动结束也抑制当前重叠时段，避免下一个轮询立刻打开。
			for _, row := range rows {
				if after.Suppressed == nil {
					after.Suppressed = make(map[string]int64)
				}
				after.Suppressed[shieldWindow(row)] = row.EndsAt.Int64
				suppressChanged = true
			}
			after.clear()
		} else {
			extendedEligible := false
			if after.State.On && !after.State.Manual && after.Extended && now >= after.AgendaEnd && now < after.State.Until {
				row, err := q.ProgressAgendaItem(ctx, after.AgendaID)
				if err != nil && !errors.Is(err, sql.ErrNoRows) {
					return err
				}
				if err == nil && !row.DoneAt.Valid && row.StartsAt == after.State.StartsAt {
					extendedEligible, err = agendaShieldEligible(ctx, q, row)
					if err != nil {
						return err
					}
					if extendedEligible {
						if err := store.ReadSetting(ctx, q, keyFor(agendaShieldPrefix, row.ID), &extendedEligible); err != nil {
							return err
						}
					}
				}
			}
			reconcileShield(&after, rows, now, extendedEligible)
		}

		if !action.start.IsZero() {
			until := action.start.UnixMilli()
			if until <= now {
				return errors.New("护盾结束时间须晚于当前时间")
			}
			if !after.State.On {
				after.State = followup.ShieldState{On: true, Title: "面试护盾", StartsAt: now}
			}
			after.State.Manual, after.State.Until = true, max(until, after.State.Until)
		}
		if action.extra != 0 {
			if !after.State.On {
				return errors.New("护盾尚未开启")
			}
			extra := action.extra.Milliseconds()
			if extra == 0 || after.State.Until+extra < after.State.Until {
				return errors.New("护盾延长时长无效")
			}
			after.State.Until += extra
			after.Extended = true
		}
		if !suppressChanged && sameShield(before.State, after.State) && before.AgendaID == after.AgendaID &&
			before.AgendaEnd == after.AgendaEnd && before.Extended == after.Extended {
			return nil
		}
		changed = true
		return nil
	}
	var err error
	if action == (shieldAction{}) {
		err = s.deps.DB.ReadTx(ctx, evaluate)
	}
	if err == nil && (action != (shieldAction{}) || changed) {
		// 在写事务里重读，避免把其他事务刚改过的面试日程覆盖。
		err = s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
			if err := evaluate(tx); err != nil || !changed {
				return nil, err
			}
			return nil, store.WriteSetting(ctx, sqlitegen.New(tx), shieldKey, after, s.deps.Now().UnixMilli())
		})
	}
	if err != nil {
		s.shieldMu.Unlock()
		return followup.ShieldState{}, err
	}
	if !sameShield(before.State, after.State) || before.AgendaID != after.AgendaID {
		if before.State.On && (!after.State.On || before.AgendaID != after.AgendaID || before.State.StartsAt != after.State.StartsAt) {
			closed := before.State
			closed.On = false
			s.shieldEvents = append(s.shieldEvents, closed)
		}
		if after.State.On {
			s.shieldEvents = append(s.shieldEvents, after.State)
		}
	}
	emit := len(s.shieldEvents) != 0 && !s.shieldEmitting
	if emit {
		s.shieldEmitting = true
	}
	s.shieldMu.Unlock()
	if emit {
		s.emitShield()
	}
	return after.State, nil
}
