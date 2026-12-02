package progress

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"cv/internal/followup"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const (
	agendaSourcePrefix = "agenda.source."
	agendaShieldPrefix = "progress.agenda_shield."
	maxReminderSeconds = int64((365 * 24 * time.Hour) / time.Second)
)

type AgendaItem struct {
	followup.AgendaInput
	ID            int64  `json:"id"`
	RemindBeforeS int64  `json:"remind_before_s"`
	RemindedAt    *int64 `json:"reminded_at,omitempty"`
	DoneAt        *int64 `json:"done_at,omitempty"`
	UpdatedAt     int64  `json:"updated_at"`
	ShieldAllowed bool   `json:"shield_allowed"`
	ShieldEnabled bool   `json:"shield_enabled"`
}

type AgendaRange struct {
	Start int64        `json:"start"`
	End   int64        `json:"end"`
	Items []AgendaItem `json:"items"`
}

type agendaOrigin struct {
	Source   followup.AgendaSource `json:"source"`
	Identity string                `json:"identity"`
}

func (s *Service) Put(ctx context.Context, in followup.AgendaInput) (int64, error) {
	var row sqlitegen.AgendaItem
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		var err error
		row, err = s.putAgenda(ctx, sqlitegen.New(tx), in, s.deps.Now().UnixMilli())
		if err != nil {
			return nil, err
		}
		return []store.Change{{Table: "agenda_items", ID: row.ID}}, nil
	})
	return row.ID, err
}

func validateAgenda(in followup.AgendaInput) error {
	switch in.Kind {
	case followup.AgendaDeadline, followup.AgendaAssessment, followup.AgendaInterview, followup.AgendaOfferReply, followup.AgendaCustom:
	default:
		return errors.New("日程类别无效")
	}
	if strings.TrimSpace(in.Title) == "" || in.StartsAt <= 0 || (in.EndsAt != nil && *in.EndsAt <= in.StartsAt) {
		return errors.New("请提供有效的日程标题和时段")
	}
	if in.RemindBefore < -time.Second || in.RemindBefore > time.Duration(maxReminderSeconds)*time.Second {
		return errors.New("提醒提前时间无效")
	}
	return nil
}

func reminderSeconds(in followup.AgendaInput) sql.NullInt64 {
	if in.RemindBefore < 0 {
		return sql.NullInt64{}
	}
	if in.RemindBefore > 0 {
		return store.Int64Value(int64((in.RemindBefore + time.Second - 1) / time.Second))
	}
	switch in.Kind {
	case followup.AgendaInterview:
		return store.Int64Value(3600)
	case followup.AgendaAssessment:
		if in.EndsAt != nil {
			return store.Int64Value(3600)
		}
		return store.Int64Value(86400)
	case followup.AgendaDeadline, followup.AgendaOfferReply:
		return store.Int64Value(86400)
	default:
		return sql.NullInt64{}
	}
}

func agendaIdentity(in followup.AgendaInput) (agendaOrigin, error) {
	if in.Source == nil {
		in.Source = &followup.AgendaSource{Kind: "manual"}
	}
	origin := agendaOrigin{Source: *in.Source}
	source := origin.Source
	switch source.Kind {
	case "email", "chat", "card", "job", "manual":
	default:
		return agendaOrigin{}, errors.New("日程来源无效")
	}
	switch {
	case source.MessageID > 0:
		origin.Identity = keyFor("message:", source.MessageID)
	case source.ProposalID > 0:
		origin.Identity = keyFor("proposal:", source.ProposalID)
	case source.EventID > 0:
		origin.Identity = keyFor("event:", source.EventID)
	case source.JobID > 0:
		origin.Identity = keyFor("job:", source.JobID)
	case in.InterviewID != nil:
		origin.Identity = keyFor("interview:", *in.InterviewID)
	case in.ApplicationID != nil && in.Kind == followup.AgendaOfferReply:
		origin.Identity = "offer_reply"
	}
	return origin, nil
}

func (s *Service) putAgenda(ctx context.Context, q *sqlitegen.Queries, in followup.AgendaInput, now int64) (sqlitegen.AgendaItem, error) {
	if err := validateAgenda(in); err != nil {
		return sqlitegen.AgendaItem{}, err
	}
	origin, err := agendaIdentity(in)
	if err != nil {
		return sqlitegen.AgendaItem{}, err
	}
	existing := sqlitegen.AgendaItem{}
	if origin.Identity != "" {
		existing, err = q.ProgressAgendaBySource(ctx, sqlitegen.ProgressAgendaBySourceParams{
			Kind: in.Kind, ApplicationID: store.NullInt64(in.ApplicationID), Identity: origin.Identity,
		})
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return sqlitegen.AgendaItem{}, err
		}
	}
	in.Title = strings.TrimSpace(in.Title)
	var row sqlitegen.AgendaItem
	allDay := int64(0)
	if in.AllDay {
		allDay = 1
	}
	if existing.ID == 0 {
		row, err = q.ProgressAgendaInsert(ctx, sqlitegen.ProgressAgendaInsertParams{
			Kind: in.Kind, Title: in.Title, StartsAt: in.StartsAt, EndsAt: store.NullInt64(in.EndsAt), AllDay: allDay,
			ApplicationID: store.NullInt64(in.ApplicationID), JobID: store.NullInt64(in.JobID), InterviewID: store.NullInt64(in.InterviewID),
			SourceEventID: store.NullID(origin.Source.EventID), RemindBeforeS: reminderSeconds(in), NowMs: now,
		})
	} else {
		row, err = q.ProgressAgendaUpdate(ctx, sqlitegen.ProgressAgendaUpdateParams{
			ID: existing.ID, Title: in.Title, StartsAt: in.StartsAt, EndsAt: store.NullInt64(in.EndsAt), AllDay: allDay,
			JobID: store.NullInt64(in.JobID), InterviewID: store.NullInt64(in.InterviewID),
			SourceEventID: store.NullID(origin.Source.EventID), RemindBeforeS: reminderSeconds(in), NowMs: now,
		})
	}
	if err != nil {
		return sqlitegen.AgendaItem{}, err
	}
	err = store.WriteSetting(ctx, q, keyFor(agendaSourcePrefix, row.ID), origin, now)
	return row, err
}

func boolInt(n int64) bool { return n != 0 }

func agendaShieldEligible(ctx context.Context, q *sqlitegen.Queries, row sqlitegen.AgendaItem) (bool, error) {
	if !row.EndsAt.Valid || boolInt(row.AllDay) {
		return false, nil
	}
	if row.Kind == followup.AgendaAssessment && !row.InterviewID.Valid {
		return true, nil
	}
	if !row.InterviewID.Valid || (row.Kind != followup.AgendaAssessment && row.Kind != followup.AgendaInterview) {
		return false, nil
	}
	kind, err := q.ProgressInterviewKind(ctx, row.InterviewID.Int64)
	if err != nil {
		return false, err
	}
	return (kind == "assessment" && row.Kind == followup.AgendaAssessment) ||
		(kind == "real" && row.Kind == followup.AgendaInterview), nil
}

func (s *Service) agendaView(ctx context.Context, q *sqlitegen.Queries, row sqlitegen.AgendaItem) (AgendaItem, error) {
	var origin agendaOrigin
	if err := store.ReadSetting(ctx, q, keyFor(agendaSourcePrefix, row.ID), &origin); err != nil {
		return AgendaItem{}, err
	}
	if origin.Source.Kind == "" {
		origin.Source.Kind = "manual"
		if row.SourceEventID.Valid {
			event, err := q.ProgressEvent(ctx, row.SourceEventID.Int64)
			if err != nil {
				return AgendaItem{}, err
			}
			origin.Source.EventID, origin.Source.MessageID = event.ID, event.MessageID.Int64
			origin.Source.Kind = event.Basis
			if event.Basis == "assistant" {
				origin.Source.Kind = "card"
			}
		}
	}
	allowed, err := agendaShieldEligible(ctx, q, row)
	if err != nil {
		return AgendaItem{}, err
	}
	enabled := allowed
	if allowed {
		if err := store.ReadSetting(ctx, q, keyFor(agendaShieldPrefix, row.ID), &enabled); err != nil {
			return AgendaItem{}, err
		}
	}
	return AgendaItem{
		AgendaInput: followup.AgendaInput{
			Kind: row.Kind, Title: row.Title, StartsAt: row.StartsAt, EndsAt: store.Int64Ptr(row.EndsAt),
			AllDay: boolInt(row.AllDay), ApplicationID: store.Int64Ptr(row.ApplicationID), JobID: store.Int64Ptr(row.JobID),
			InterviewID: store.Int64Ptr(row.InterviewID), Source: &origin.Source,
		},
		ID: row.ID, RemindBeforeS: row.RemindBeforeS.Int64, DoneAt: store.Int64Ptr(row.DoneAt),
		RemindedAt: store.Int64Ptr(row.RemindedAt), UpdatedAt: row.UpdatedAt, ShieldAllowed: allowed, ShieldEnabled: enabled,
	}, nil
}

func (s *Service) Week(ctx context.Context, anchorMs int64) (AgendaRange, error) {
	at := time.UnixMilli(anchorMs).In(s.deps.Now().Location())
	start := time.Date(at.Year(), at.Month(), at.Day(), 0, 0, 0, 0, at.Location())
	start = start.AddDate(0, 0, -((int(at.Weekday()) + 6) % 7))
	return s.agendaRange(ctx, start, start.AddDate(0, 0, 7))
}

func (s *Service) Month(ctx context.Context, anchorMs int64) (AgendaRange, error) {
	at := time.UnixMilli(anchorMs).In(s.deps.Now().Location())
	start := time.Date(at.Year(), at.Month(), 1, 0, 0, 0, 0, at.Location())
	return s.agendaRange(ctx, start, start.AddDate(0, 1, 0))
}

func (s *Service) agendaRange(ctx context.Context, start, end time.Time) (AgendaRange, error) {
	result := AgendaRange{Start: start.UnixMilli(), End: end.UnixMilli(), Items: []AgendaItem{}}
	if err := s.syncDeadlines(ctx); err != nil {
		return AgendaRange{}, err
	}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		rows, err := q.ProgressAgendaRange(ctx, sqlitegen.ProgressAgendaRangeParams{StartMs: result.Start, EndMs: result.End})
		if err != nil {
			return err
		}
		for _, row := range rows {
			item, err := s.agendaView(ctx, q, row)
			if err != nil {
				return err
			}
			result.Items = append(result.Items, item)
		}
		return nil
	})
	return result, err
}

func (s *Service) GetAgenda(ctx context.Context, id int64) (AgendaItem, error) {
	var item AgendaItem
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		row, err := q.ProgressAgendaItem(ctx, id)
		if err != nil {
			return err
		}
		item, err = s.agendaView(ctx, q, row)
		return err
	})
	return item, err
}

type ManualAgenda struct {
	Title         string `json:"title"`
	StartsAt      int64  `json:"starts_at"`
	EndsAt        *int64 `json:"ends_at,omitempty"`
	AllDay        bool   `json:"all_day,omitempty"`
	RemindBeforeS int64  `json:"remind_before_s,omitempty"`
}

func (s *Service) AddAgenda(ctx context.Context, item ManualAgenda) (int64, error) {
	var id int64
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		var err error
		id, err = s.AddAgendaTx(ctx, tx, item)
		return []store.Change{{Table: "agenda_items", ID: id}}, err
	})
	return id, err
}

func (s *Service) AddAgendaTx(ctx context.Context, tx *sql.Tx, item ManualAgenda) (int64, error) {
	if item.RemindBeforeS < 0 || item.RemindBeforeS > maxReminderSeconds {
		return 0, errors.New("提醒提前时间无效")
	}
	row, err := s.putAgenda(ctx, sqlitegen.New(tx), followup.AgendaInput{
		Kind: followup.AgendaCustom, Title: item.Title, StartsAt: item.StartsAt, EndsAt: item.EndsAt, AllDay: item.AllDay,
		RemindBefore: time.Duration(item.RemindBeforeS) * time.Second,
	}, s.deps.Now().UnixMilli())
	return row.ID, err
}

func (s *Service) MoveAgenda(ctx context.Context, id, startsAt int64, endsAt *int64) error {
	if startsAt <= 0 || (endsAt != nil && *endsAt <= startsAt) {
		return errors.New("日程时段无效")
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		row, err := q.ProgressAgendaItem(ctx, id)
		if err != nil {
			return nil, err
		}
		if err := editableAgenda(ctx, q, row); err != nil {
			return nil, err
		}
		now := s.deps.Now().UnixMilli()
		_, err = q.ProgressAgendaUpdate(ctx, sqlitegen.ProgressAgendaUpdateParams{
			ID: id, Title: row.Title, StartsAt: startsAt, EndsAt: store.NullInt64(endsAt), AllDay: row.AllDay,
			JobID: row.JobID, InterviewID: row.InterviewID, SourceEventID: row.SourceEventID,
			RemindBeforeS: row.RemindBeforeS, NowMs: now,
		})
		if err != nil {
			return nil, err
		}
		changes := []store.Change{{Table: "agenda_items", ID: id}}
		if row.InterviewID.Valid {
			err = q.ProgressUpdateInterviewTime(ctx, sqlitegen.ProgressUpdateInterviewTimeParams{
				ID: row.InterviewID.Int64, StartsAt: store.Int64Value(startsAt), DurationS: durationSeconds(startsAt, endsAt), NowMs: now,
			})
			changes = append(changes, store.Change{Table: "interviews", ID: row.InterviewID.Int64})
		}
		return changes, err
	})
}

func editableAgenda(ctx context.Context, q *sqlitegen.Queries, row sqlitegen.AgendaItem) error {
	var source agendaOrigin
	if err := store.ReadSetting(ctx, q, keyFor(agendaSourcePrefix, row.ID), &source); err != nil {
		return err
	}
	if row.Kind == followup.AgendaDeadline && source.Source.Kind == "job" {
		return errors.New("请在岗位详情更正网申截止时间")
	}
	return nil
}

func deleteAgenda(ctx context.Context, q *sqlitegen.Queries, id int64) error {
	if _, err := q.ProgressAgendaDelete(ctx, id); err != nil {
		return err
	}
	if err := q.ProgressDeleteSetting(ctx, keyFor(agendaSourcePrefix, id)); err != nil {
		return err
	}
	return q.ProgressDeleteSetting(ctx, keyFor(agendaShieldPrefix, id))
}

func (s *Service) DeleteAgenda(ctx context.Context, id int64) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		row, err := q.ProgressAgendaItem(ctx, id)
		if err != nil {
			return nil, err
		}
		if err := editableAgenda(ctx, q, row); err != nil {
			return nil, err
		}
		return []store.Change{{Table: "agenda_items", ID: id}}, deleteAgenda(ctx, q, id)
	})
}

func (s *Service) SetAgendaDone(ctx context.Context, id int64, done bool) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		row, err := q.ProgressAgendaItem(ctx, id)
		if err != nil || row.DoneAt.Valid == done {
			return nil, err
		}
		now := s.deps.Now().UnixMilli()
		marked := sql.NullInt64{}
		if done {
			marked = store.Int64Value(now)
		}
		n, err := q.ProgressAgendaDone(ctx, sqlitegen.ProgressAgendaDoneParams{ID: id, DoneAt: marked, NowMs: now})
		if n == 0 || err != nil {
			return nil, err
		}
		return []store.Change{{Table: "agenda_items", ID: id}}, nil
	})
}

func (s *Service) SetAgendaShield(ctx context.Context, id int64, enabled bool) error {
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		row, err := q.ProgressAgendaItem(ctx, id)
		if err != nil {
			return nil, err
		}
		allowed, err := agendaShieldEligible(ctx, q, row)
		if err != nil {
			return nil, err
		}
		if !allowed {
			return nil, errors.New("这项日程没有可自动开启护盾的时段")
		}
		return []store.Change{{Table: "agenda_items", ID: id}}, store.WriteSetting(ctx, q, keyFor(agendaShieldPrefix, id), enabled, s.deps.Now().UnixMilli())
	})
	if err != nil {
		return err
	}
	return s.TickShield(ctx)
}

func (s *Service) syncDeadlines(ctx context.Context) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		jobs, err := q.ProgressEligibleDeadlines(ctx)
		if err != nil {
			return nil, err
		}
		stored, err := q.ProgressJobDeadlineAgenda(ctx)
		if err != nil {
			return nil, err
		}
		old := make(map[int64]sqlitegen.AgendaItem, len(stored))
		for _, row := range stored {
			old[row.JobID.Int64] = row
		}
		var changes []store.Change
		now := s.deps.Now().UnixMilli()
		for _, job := range jobs {
			if job.Deadline.Int64 <= 0 {
				continue
			}
			title := job.Company + " · " + job.Title + "网申截止"
			row := old[job.ID]
			delete(old, job.ID)
			if row.StartsAt == job.Deadline.Int64 && row.Title == title {
				continue
			}
			item, err := s.putAgenda(ctx, q, followup.AgendaInput{
				Kind: followup.AgendaDeadline, Title: title, StartsAt: job.Deadline.Int64, JobID: &job.ID,
				Source: &followup.AgendaSource{Kind: "job", JobID: job.ID},
			}, now)
			if err != nil {
				return nil, err
			}
			changes = append(changes, store.Change{Table: "agenda_items", ID: item.ID})
		}
		for _, item := range old {
			if err := deleteAgenda(ctx, q, item.ID); err != nil {
				return nil, err
			}
			changes = append(changes, store.Change{Table: "agenda_items", ID: item.ID})
		}
		return changes, nil
	})
}

func (s *Service) RunReminders(ctx context.Context) error {
	if err := s.syncDeadlines(ctx); err != nil || s.deps.Notifier == nil {
		return err
	}
	var notices []followup.Notice
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		now := store.Int64Value(s.deps.Now().UnixMilli())
		rows, err := q.ProgressDueReminders(ctx, now.Int64)
		if err != nil {
			return nil, err
		}
		var changes []store.Change
		for _, row := range rows {
			if err := q.ProgressMarkReminder(ctx, sqlitegen.ProgressMarkReminderParams{ID: row.ID, NowMs: now}); err != nil {
				return nil, err
			}
			notices = append(notices, followup.Notice{Kind: "reminder", Title: row.Title, AgendaID: row.ID,
				ApplicationID: row.ApplicationID.Int64, JobID: row.JobID.Int64})
			changes = append(changes, store.Change{Table: "agenda_items", ID: row.ID})
		}
		return changes, nil
	})
	if err != nil {
		return fmt.Errorf("保存日程提醒：%w", err)
	}
	for _, notice := range notices {
		s.deps.Notifier.Notify(context.WithoutCancel(ctx), notice)
	}
	return nil
}
