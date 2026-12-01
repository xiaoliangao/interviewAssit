package profile

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type Experience struct {
	ID        int64          `json:"id"`
	Kind      ExperienceKind `json:"kind"`
	Title     string         `json:"title"`
	Org       string         `json:"org"`
	Period    string         `json:"period"`
	Claims    []Claim        `json:"claims"`
	CreatedAt int64          `json:"created_at"`
	UpdatedAt int64          `json:"updated_at"`
}

type Claim struct {
	ID          int64       `json:"id"`
	Code        string      `json:"code"`
	Title       string      `json:"title"`
	Text        string      `json:"text"`
	Involvement Involvement `json:"involvement"`
	HasMetric   bool        `json:"has_metric"`
	Metrics     []Span      `json:"metrics"`
	Backed      bool        `json:"backed"`
	Sources     []Source    `json:"sources"`
	Uses        int         `json:"uses"`
}

type Source struct {
	ID      int64      `json:"id"`
	Kind    SourceKind `json:"kind"`
	Ref     string     `json:"ref"`
	Name    string     `json:"name"`
	Excerpt string     `json:"excerpt"`
}

type ClaimEdit struct {
	Title       *string      `json:"title,omitempty"`
	Text        *string      `json:"text,omitempty"`
	Involvement *Involvement `json:"involvement,omitempty"`
}

type ExperienceEdit struct {
	Title  *string `json:"title,omitempty"`
	Org    *string `json:"org,omitempty"`
	Period *string `json:"period,omitempty"`
}

var periodStart = regexp.MustCompile(`(?:^|[^0-9])([12][0-9]{3})(?:[./年-](0?[1-9]|1[0-2])(?:[^0-9]|$))?`)

func periodOrder(period string) int {
	date := periodStart.FindStringSubmatch(period)
	if date == nil {
		return 0
	}
	year, _ := strconv.Atoi(date[1])
	month, _ := strconv.Atoi(date[2])
	return year*12 + month
}

func (s *Service) Experiences(ctx context.Context) ([]Experience, error) {
	experiences := make([]Experience, 0)
	err := s.read(ctx, func(q *sqlitegen.Queries) error {
		rows, err := q.ProfileExperiences(ctx)
		if err != nil {
			return err
		}
		claims, err := q.ProfileClaims(ctx)
		if err != nil {
			return err
		}
		sources, err := q.ProfileSources(ctx)
		if err != nil {
			return err
		}
		uses, err := claimUses(ctx, q)
		if err != nil {
			return err
		}

		sourcesByClaim := make(map[int64][]Source)
		for _, src := range sources {
			kind := SourceKind(src.Kind)
			name := src.Name
			if name == "" {
				name = sourceName(kind, src.Ref)
			}
			sourcesByClaim[src.ClaimID] = append(sourcesByClaim[src.ClaimID], Source{
				ID: src.ID, Kind: kind, Ref: src.Ref, Name: name, Excerpt: src.Excerpt.String,
			})
		}

		claimsByExperience := make(map[int64][]Claim)
		for _, row := range claims {
			claim := Claim{
				ID: row.ID, Code: row.Code, Title: row.Title.String, Text: row.Text,
				Involvement: Involvement(row.Involvement.String),
				Metrics:     Metrics(row.Text), Sources: sourcesByClaim[row.ID], Uses: uses[row.ID],
			}
			if claim.Sources == nil {
				claim.Sources = []Source{}
			}
			claim.HasMetric = len(claim.Metrics) > 0
			claim.Backed = claim.HasMetric && slices.ContainsFunc(claim.Sources, func(source Source) bool {
				return slices.Contains(BackedKinds, source.Kind)
			})
			claimsByExperience[row.ExperienceID] = append(claimsByExperience[row.ExperienceID], claim)
		}

		order := map[ExperienceKind]int{Work: 0, Project: 1, Award: 2, Education: 3}
		for _, row := range rows {
			claims := claimsByExperience[row.ID]
			if claims == nil {
				claims = []Claim{}
			}
			experiences = append(experiences, Experience{
				ID: row.ID, Kind: ExperienceKind(row.Kind), Title: row.Title,
				Org: row.Org.String, Period: row.Period.String, Claims: claims,
				CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
			})
		}
		slices.SortStableFunc(experiences, func(a, b Experience) int {
			if a.Kind != b.Kind {
				return order[a.Kind] - order[b.Kind]
			}
			return periodOrder(b.Period) - periodOrder(a.Period)
		})
		return nil
	})
	return experiences, err
}

func claimUses(ctx context.Context, q *sqlitegen.Queries) (map[int64]int, error) {
	contents, err := q.ProfileResumeContents(ctx)
	if err != nil {
		return nil, err
	}
	uses := make(map[int64]int)
	for _, content := range contents {
		var resume struct {
			ClaimIDs []json.RawMessage `json:"claim_ids"`
		}
		if err := json.Unmarshal([]byte(content), &resume); err != nil {
			return nil, err
		}
		seen := make(map[int64]bool)
		for _, raw := range resume.ClaimIDs {
			id, err := strconv.ParseInt(string(raw), 10, 64)
			if err == nil && !seen[id] {
				uses[id]++
				seen[id] = true
			}
		}
	}
	return uses, nil
}

func sourceName(kind SourceKind, ref string) string {
	switch kind {
	case FromResume:
		return "导入的简历"
	case FromPaste:
		return "粘贴的文字"
	case FromChat:
		return "建档访谈"
	case FromGitHub:
		if ref != "" {
			return ref
		}
		return "GitHub"
	case FromUpload:
		return "上传的附件"
	case FromMock:
		return "模拟面试"
	case FromInterview:
		return "真实面试"
	case FromManual:
		if ref == confirmedRef {
			return "你确认的"
		}
		return "手动编辑"
	default:
		return "其他出处"
	}
}

func (s *Service) UpdateClaim(ctx context.Context, id int64, edit ClaimEdit) error {
	return s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		claim, err := q.ProfileClaim(ctx, id)
		if err != nil {
			return nil, err
		}
		if edit.Title != nil {
			claim.Title = optional(*edit.Title)
		}
		if edit.Involvement != nil {
			switch *edit.Involvement {
			case Lead, Member, Aware, "":
				claim.Involvement = optional(string(*edit.Involvement))
			default:
				return nil, errors.New("参与程度无效")
			}
		}
		changes := []store.Change{{Table: "claims", ID: id}}
		now := max(s.now().UnixMilli(), claim.UpdatedAt+1)
		if edit.Text != nil && *edit.Text != claim.Text {
			claim.Text = *edit.Text
			claim.HasMetric = 0
			if len(Metrics(claim.Text)) != 0 {
				claim.HasMetric = 1
			}
			sourceID, err := q.ProfileInsertSource(ctx, sqlitegen.ProfileInsertSourceParams{
				ClaimID: id, Kind: string(FromManual), Ref: "manual", Excerpt: optional(claim.Text), CreatedAt: now,
			})
			if err != nil {
				return nil, err
			}
			changes = append(changes, store.Change{Table: "claim_sources", ID: sourceID})
		}
		err = q.ProfileUpdateClaim(ctx, sqlitegen.ProfileUpdateClaimParams{
			ID: id, Title: claim.Title, Text: claim.Text, Involvement: claim.Involvement,
			HasMetric: claim.HasMetric, UpdatedAt: now,
		})
		return changes, err
	})
}

// confirmedRef 标出「你确认的」：定制简历时在朱红标记上点「属实，补进经历要点」，把那处数字或技术补进要点。
const confirmedRef = "confirmed"

// ConfirmClaim 把要点改成你确认过的说法，出处记「你确认的」（APP-03）。oldText 是你看到的那一版，
// 要点在这期间被改过就拒绝，免得覆盖别处的修改。
func (s *Service) ConfirmClaim(ctx context.Context, id int64, oldText, text string) error {
	text = strings.TrimSpace(text)
	if text == "" {
		return errors.New("要点不能为空")
	}
	return s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		claim, err := q.ProfileClaim(ctx, id)
		if err != nil {
			return nil, err
		}
		if claim.Text != oldText {
			return nil, errors.New("这条要点刚被改过，请重新打开再确认")
		}
		now := max(s.now().UnixMilli(), claim.UpdatedAt+1)
		hasMetric := int64(0)
		if len(Metrics(text)) != 0 {
			hasMetric = 1
		}
		sourceID, err := q.ProfileInsertSource(ctx, sqlitegen.ProfileInsertSourceParams{
			ClaimID: id, Kind: string(FromManual), Ref: confirmedRef, Excerpt: optional(text), CreatedAt: now,
		})
		if err != nil {
			return nil, err
		}
		err = q.ProfileUpdateClaim(ctx, sqlitegen.ProfileUpdateClaimParams{
			ID: id, Title: claim.Title, Text: text, Involvement: claim.Involvement, HasMetric: hasMetric, UpdatedAt: now,
		})
		return []store.Change{{Table: "claims", ID: id}, {Table: "claim_sources", ID: sourceID}}, err
	})
}

func (s *Service) DeleteClaim(ctx context.Context, id int64) error {
	return s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		if _, err := q.ProfileDeleteClaim(ctx, id); err != nil {
			return nil, err
		}
		return []store.Change{{Table: "claims", ID: id}, {Table: "claim_sources"}}, nil
	})
}

func (s *Service) UpdateExperience(ctx context.Context, id int64, edit ExperienceEdit) error {
	return s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		params := sqlitegen.ProfileUpdateExperienceParams{
			ID: id, UpdatedAt: s.now().UnixMilli(), Org: edit.Org, Period: edit.Period,
		}
		if edit.Title != nil {
			params.Title.String, params.Title.Valid = *edit.Title, true
		}
		_, err := q.ProfileUpdateExperience(ctx, params)
		return []store.Change{{Table: "experiences", ID: id}}, err
	})
}

func (s *Service) DeleteExperience(ctx context.Context, id int64) error {
	return s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		if err := q.ProfileDeleteExperienceClaims(ctx, id); err != nil {
			return nil, err
		}
		if _, err := q.ProfileDeleteExperience(ctx, id); err != nil {
			return nil, err
		}
		return []store.Change{{Table: "experiences", ID: id}, {Table: "claims"}, {Table: "claim_sources"}}, nil
	})
}

func (s *Service) AddEvidence(ctx context.Context, claimID, attachmentID int64) error {
	return s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		sourceID, err := q.ProfileAddEvidence(ctx, sqlitegen.ProfileAddEvidenceParams{
			ClaimID: claimID, AttachmentID: attachmentID, CreatedAt: s.now().UnixMilli(),
		})
		if errors.Is(err, sql.ErrNoRows) {
			if _, err := q.ProfileClaim(ctx, claimID); err != nil {
				return nil, err
			}
			_, err := q.ProfileAttachment(ctx, attachmentID)
			return nil, err
		}
		if err != nil {
			return nil, err
		}
		return []store.Change{{Table: "claim_sources", ID: sourceID}}, nil
	})
}

func (s *Service) RemoveSource(ctx context.Context, sourceID int64) error {
	return s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		_, err := q.ProfileDeleteSource(ctx, sourceID)
		return []store.Change{{Table: "claim_sources", ID: sourceID}}, err
	})
}
