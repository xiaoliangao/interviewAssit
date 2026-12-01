package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"cv/internal/followup"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type ApplicationSummary struct {
	ApplicationID   int64  `json:"application_id"`
	TargetID        int64  `json:"target_id"`
	Company         string `json:"company"`
	Role            string `json:"role"`
	Status          string `json:"status"`
	AppliedAt       *int64 `json:"applied_at,omitempty"`
	NextInterviewAt *int64 `json:"next_interview_at,omitempty"`
	RecentNoteCount int64  `json:"recent_note_count"`
	Collecting      bool   `json:"collecting"`
}

type PersonalNote struct {
	ID        int64  `json:"id"`
	Summary   string `json:"summary"`
	Body      string `json:"body,omitempty"`
	CreatedAt int64  `json:"created_at"`
}

type RecapItem struct {
	InterviewID int64          `json:"interview_id"`
	Round       string         `json:"round,omitempty"`
	ScheduledAt *int64         `json:"scheduled_at,omitempty"`
	Recap       followup.Recap `json:"recap"`
}

type ApplicationBrief struct {
	ApplicationID        int64            `json:"application_id"`
	Company              string           `json:"company"`
	Role                 string           `json:"role"`
	RecentNoteCount      int64            `json:"recent_note_count"`
	FirstRoundFlow       []FlowStage      `json:"first_round_flow,omitempty"`
	FirstRoundFlowPublic bool             `json:"first_round_flow_public,omitempty"`
	FlowModel            string           `json:"flow_model,omitempty"`
	FlowPromptVersion    string           `json:"flow_prompt_version,omitempty"`
	Questions            []QuestionDetail `json:"questions"`
	QuestionCount        int              `json:"question_count"`
	QuestionGroups       []QuestionGroup  `json:"question_groups"`
	PersonalNotes        []PersonalNote   `json:"personal_notes"`
	Recaps               []RecapItem      `json:"recaps"`
}

func (s *Service) ListApplications(ctx context.Context, targetID int64) ([]ApplicationSummary, error) {
	now := s.deps.Now()
	since := now.AddDate(0, -3, 0).UnixMilli()
	apps := make([]ApplicationSummary, 0)
	err := s.read(ctx, func(q *sqlitegen.Queries) error {
		rows, err := q.LibraryApplicationRows(ctx, sqlitegen.LibraryApplicationRowsParams{
			TargetID: targetID, NowMs: idValue(now.UnixMilli()),
		})
		if err != nil {
			return err
		}
		for _, row := range rows {
			count, err := q.LibraryPublicCount(ctx, sqlitegen.LibraryPublicCountParams{
				CompanyID: row.CompanyID, Role: row.Role, Since: since,
			})
			if err != nil {
				return err
			}
			apps = append(apps, ApplicationSummary{
				ApplicationID: row.ID, TargetID: row.TargetID, Company: row.Company, Role: row.Role, Status: row.Status,
				AppliedAt: milliseconds(row.AppliedAt), NextInterviewAt: milliseconds(idValue(row.NextInterviewAt)),
				RecentNoteCount: count, Collecting: row.Collecting,
			})
		}
		return nil
	})
	return apps, err
}

func personalNotes(ctx context.Context, q *sqlitegen.Queries, appID int64, includeBody bool) ([]PersonalNote, error) {
	rows, err := q.LibraryPersonalNotes(ctx, idValue(appID))
	if err != nil {
		return nil, err
	}
	notes := make([]PersonalNote, 0, len(rows))
	for _, row := range rows {
		note := PersonalNote{ID: row.ID, Summary: row.Summary, CreatedAt: row.CreatedAt}
		if includeBody {
			note.Body = row.Body.String
		}
		notes = append(notes, note)
	}
	return notes, nil
}

func (s *Service) PersonalNotes(ctx context.Context, appID int64) ([]PersonalNote, error) {
	var notes []PersonalNote
	err := s.read(ctx, func(q *sqlitegen.Queries) error {
		var err error
		notes, err = personalNotes(ctx, q, appID, true)
		return err
	})
	return notes, err
}

// Brief 回读各表再写回归纳，以纳入晚于采集任务的速记和复盘。
func (s *Service) Brief(ctx context.Context, appID int64) (ApplicationBrief, error) {
	var brief ApplicationBrief
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		app, err := application(ctx, q, appID)
		if err != nil {
			return nil, err
		}
		var changed bool
		brief, changed, err = s.writeBrief(ctx, q, app, flowEvidence{})
		if err != nil || !changed {
			return nil, err
		}
		return []store.Change{{Table: "application_briefs", ID: appID}}, nil
	})
	return brief, err
}

func (s *Service) writeBrief(ctx context.Context, q *sqlitegen.Queries, app sqlitegen.LibraryApplicationRow, flow flowEvidence,
) (ApplicationBrief, bool, error) {
	brief := ApplicationBrief{ApplicationID: app.ID, Company: app.Company, Role: app.Role}
	if len(flow.stages) == 0 || !flow.public {
		existing, err := q.LibraryExistingFlow(ctx, sqlitegen.LibraryExistingFlowParams{
			ApplicationID: app.ID, CompanyID: app.CompanyID, Role: app.Role,
		})
		if err == nil {
			if err := json.Unmarshal([]byte(existing.Flow), &flow.stages); err != nil {
				return ApplicationBrief{}, false, err
			}
			flow.public, flow.model, flow.promptVersion = existing.Public != 0, existing.FlowModel, existing.FlowPromptVersion
		} else if !errors.Is(err, sql.ErrNoRows) {
			return ApplicationBrief{}, false, err
		}
	}
	brief.FirstRoundFlow, brief.FirstRoundFlowPublic = flow.stages, flow.public
	brief.FlowModel, brief.FlowPromptVersion = flow.model, flow.promptVersion
	questions, err := applicationDetails(ctx, q, app, -1)
	if err != nil {
		return ApplicationBrief{}, false, err
	}
	counts := make(map[string]int)
	for _, item := range questions {
		counts[item.Kind]++
	}
	brief.QuestionCount, brief.QuestionGroups = len(questions), groups(counts)
	brief.Questions = questions
	brief.PersonalNotes, err = personalNotes(ctx, q, app.ID, false)
	if err != nil {
		return ApplicationBrief{}, false, err
	}
	rows, err := q.LibraryRecaps(ctx, idValue(app.ID))
	if err != nil {
		return ApplicationBrief{}, false, err
	}
	brief.Recaps = make([]RecapItem, 0, len(rows))
	for _, row := range rows {
		item := RecapItem{InterviewID: row.ID, Round: row.Round.String, ScheduledAt: milliseconds(row.ScheduledAt)}
		if err := json.Unmarshal([]byte(row.Recap.String), &item.Recap); err != nil {
			return ApplicationBrief{}, false, err
		}
		if !item.Recap.Skipped {
			brief.Recaps = append(brief.Recaps, item)
		}
	}
	now := s.deps.Now()
	brief.RecentNoteCount, err = q.LibraryPublicCount(ctx, sqlitegen.LibraryPublicCountParams{
		CompanyID: app.CompanyID, Role: app.Role, Since: now.AddDate(0, -3, 0).UnixMilli(),
	})
	if err != nil {
		return ApplicationBrief{}, false, err
	}
	raw, err := json.Marshal(brief)
	if err != nil {
		return ApplicationBrief{}, false, err
	}
	rowsChanged, err := q.LibraryWriteBrief(ctx, sqlitegen.LibraryWriteBriefParams{
		ApplicationID: app.ID, LibraryJson: string(raw), Model: flow.model, PromptVersion: flow.promptVersion, NowMs: now.UnixMilli(),
	})
	return brief, rowsChanged > 0, err
}
