package applications

import (
	"context"
	"database/sql"
	"errors"
	"strconv"

	"cv/internal/apply"
	"cv/internal/store/sqlitegen"
)

type ListFilter struct {
	TargetID int64        `json:"target_id"`
	Status   apply.Status `json:"status"`
	Limit    int64        `json:"limit"`
	Offset   int64        `json:"offset"`
}

type Summary struct {
	apply.Application
	Title    string `json:"title"`
	Company  string `json:"company"`
	URL      string `json:"url,omitempty"`
	Platform string `json:"platform"`
}

type Event struct {
	ID          int64        `json:"id"`
	From        apply.Status `json:"from_status,omitempty"`
	To          apply.Status `json:"to_status"`
	Basis       apply.Basis  `json:"basis"`
	MessageID   *int64       `json:"message_id"`
	Quote       string       `json:"quote,omitempty"`
	ConfirmedAt int64        `json:"confirmed_at"`
}

type Detail struct {
	Summary
	PDFImportID int64      `json:"pdf_import_id,omitempty"`
	Events      []Event    `json:"events"`
	Versions    []Versions `json:"versions"`
}

func (s *Service) List(ctx context.Context, filter ListFilter) ([]Summary, error) {
	if filter.Limit == 0 {
		filter.Limit = 50
	}
	_, known := transitions[filter.Status]
	if filter.Limit < 1 || filter.Limit > 200 || filter.Offset < 0 || filter.TargetID < 0 || (filter.Status != "" && !known) {
		return nil, errors.New("投递列表筛选条件无效")
	}
	result := []Summary{}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := sqlitegen.New(tx).ApplicationList(ctx, sqlitegen.ApplicationListParams{
			TargetID: filter.TargetID, Status: string(filter.Status), PageLimit: filter.Limit, PageOffset: filter.Offset,
		})
		if err != nil {
			return err
		}
		for _, row := range rows {
			result = append(result, Summary{view(row.Application), row.Title, row.Company, row.Url.String, row.Platform})
		}
		return nil
	})
	return result, err
}

func (s *Service) Detail(ctx context.Context, id int64) (Detail, error) {
	result := Detail{Events: []Event{}, Versions: []Versions{}}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		row, err := q.ApplicationDetail(ctx, id)
		if err != nil {
			return err
		}
		result.Summary = Summary{view(row.Application), row.Title, row.Company, row.Url.String, row.Platform}
		pdf, err := q.GetSetting(ctx, settingKey("apply.pdf", id))
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		result.PDFImportID, _ = strconv.ParseInt(pdf, 10, 64)
		rows, err := q.ApplicationEvents(ctx, id)
		if err != nil {
			return err
		}
		for _, event := range rows {
			result.Events = append(result.Events, Event{
				ID: event.ID, From: apply.Status(event.FromStatus.String), To: apply.Status(event.ToStatus),
				Basis: apply.Basis(event.Basis), MessageID: intPtr(event.MessageID),
				Quote: event.Quote.String, ConfirmedAt: event.ConfirmedAt,
			})
		}
		for _, kind := range []string{SnapshotJD, SnapshotResume, SnapshotForm, SnapshotGreeting} {
			v, err := versions(ctx, q, id, kind)
			if err != nil {
				return err
			}
			result.Versions = append(result.Versions, v)
		}
		return nil
	})
	return result, err
}
