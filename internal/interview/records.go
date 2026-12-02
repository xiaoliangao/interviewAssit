package interview

import (
	"context"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type MockRecord struct {
	ID            int64  `json:"id"`
	ApplicationID *int64 `json:"application_id,omitempty"`
	Company       string `json:"company,omitempty"`
	JobTitle      string `json:"job_title,omitempty"`
	Mode          string `json:"mode"`
	StartedAt     int64  `json:"started_at"`
	EndedAt       *int64 `json:"ended_at,omitempty"`
	Questions     int    `json:"questions"`
	Practice      bool   `json:"practice"`
}

// Mocks 按开场时间从新到旧列出模拟。尚未开场时显示准备时间。
func (s *Service) Mocks(ctx context.Context) ([]MockRecord, error) {
	result := []MockRecord{}
	err := s.read(ctx, func(q *sqlitegen.Queries) error {
		rows, err := q.InterviewMocks(ctx)
		if err != nil {
			return err
		}
		for _, row := range rows {
			result = append(result, MockRecord{
				ID: row.ID, ApplicationID: store.Int64Ptr(row.ApplicationID), Company: row.Company, JobTitle: row.JobTitle,
				Mode: row.Mode, StartedAt: row.StartedAt, EndedAt: store.Int64Ptr(row.EndedAt),
				Questions: int(row.Questions), Practice: row.Practice != 0,
			})
		}
		return nil
	})
	return result, err
}
