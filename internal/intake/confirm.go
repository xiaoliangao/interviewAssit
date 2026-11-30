package intake

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type Edit struct {
	Ref         string               `json:"ref"`
	Skip        *bool                `json:"skip,omitempty"`
	Involvement *profile.Involvement `json:"involvement,omitempty"`
}

type Confirmed struct {
	Experiences int `json:"experiences"`
	Reused      int `json:"reused"`
	Claims      int `json:"claims"`
	Sources     int `json:"sources"`
	Registry    int `json:"registry"`
	Conflicts   int `json:"conflicts"`
}

func (s *Service) Update(ctx context.Context, id int64, edits []Edit) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		row, err := importByID(ctx, q, id)
		if err != nil {
			return nil, err
		}
		if row.Status != "draft" {
			return nil, errNotDraft
		}
		d, err := decodeDraft(row)
		if err != nil {
			return nil, err
		}
		type editable struct {
			skip        *bool
			involvement *profile.Involvement
		}
		items := make(map[string]editable)
		for i := range d.Experiences {
			x := &d.Experiences[i]
			items[x.Ref] = editable{skip: &x.Skip}
			for j := range x.Claims {
				c := &x.Claims[j]
				items[c.Ref] = editable{skip: &c.Skip, involvement: &c.Involvement}
			}
		}
		for i := range d.Registry {
			f := &d.Registry[i]
			items[f.Ref] = editable{skip: &f.Skip}
		}
		for _, edit := range edits {
			item, ok := items[edit.Ref]
			if !ok {
				return nil, errors.New("没有找到要修改的草稿条目")
			}
			if edit.Skip != nil {
				*item.skip = *edit.Skip
			}
			if edit.Involvement != nil {
				if item.involvement == nil || !validInvolvement(*edit.Involvement) {
					return nil, errors.New("参与程度只能用于要点，取主导、参与、了解或留空")
				}
				*item.involvement = *edit.Involvement
			}
		}
		if len(edits) == 0 {
			return nil, nil
		}
		err = saveDraft(ctx, q, id, d, "draft", "", s.deps.Now().UnixMilli())
		return []store.Change{{Table: "imports", ID: id}}, err
	})
}

func (s *Service) Confirm(ctx context.Context, id int64) (Confirmed, error) {
	var result Confirmed
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		row, err := importByID(ctx, q, id)
		if err != nil {
			return nil, err
		}
		d, err := decodeDraft(row)
		if err != nil {
			return nil, err
		}
		if row.Status == "confirmed" {
			if d.Confirmed != nil {
				result = *d.Confirmed
			}
			return nil, nil
		}
		if row.Status != "draft" {
			return nil, errNotDraft
		}

		now := s.deps.Now().UnixMilli()
		source := fmt.Sprintf("import:%d", id)
		changes := []store.Change{{Table: "imports", ID: row.ID}}
		for _, x := range d.Experiences {
			if x.Skip {
				continue
			}
			experienceID, inserted, err := confirmExperience(ctx, q, x, d.ExperienceID[x.Ref], now)
			if err != nil {
				return nil, err
			}
			if inserted {
				result.Experiences++
				changes = append(changes, store.Change{Table: "experiences", ID: experienceID})
			} else {
				result.Reused++
			}
			for _, claim := range x.Claims {
				if claim.Skip {
					continue
				}
				claimID, err := confirmClaim(ctx, q, claim, experienceID, row.Kind, source, now)
				if err != nil {
					return nil, err
				}
				result.Claims++
				result.Sources++
				changes = append(changes, store.Change{Table: "claims", ID: claimID}, store.Change{Table: "claim_sources"})
			}
		}
		result.Registry, result.Conflicts, err = s.confirmRegistry(ctx, tx, d.Registry, source)
		if err != nil {
			return nil, err
		}
		if result.Registry > 0 {
			changes = append(changes, store.Change{Table: "registry_fields"})
		}
		d.Confirmed = &result
		err = saveDraft(ctx, q, id, d, "confirmed", "", now)
		return changes, err
	})
	if err != nil {
		if errors.Is(err, errNotDraft) || errors.Is(err, errNotFound) {
			return Confirmed{}, err
		}
		return Confirmed{}, errors.New("无法确认建档草稿")
	}
	return result, nil
}

func confirmExperience(ctx context.Context, q *sqlitegen.Queries, x profile.DraftExperience, preferred, now int64) (int64, bool, error) {
	if preferred > 0 {
		row, err := q.IntakeExperience(ctx, preferred)
		if !errors.Is(err, sql.ErrNoRows) {
			return row.ID, false, err
		}
	}
	id, err := q.IntakeFindExperience(ctx, sqlitegen.IntakeFindExperienceParams{Kind: string(x.Kind), Title: x.Title,
		Org: sql.NullString{String: x.Org, Valid: true}})
	if !errors.Is(err, sql.ErrNoRows) {
		return id, false, err
	}
	id, err = q.IntakeInsertExperience(ctx, sqlitegen.IntakeInsertExperienceParams{
		Kind: string(x.Kind), Title: x.Title, Org: nullable(x.Org), Period: nullable(x.Period), CreatedAt: now, UpdatedAt: now,
	})
	return id, true, err
}

func confirmClaim(ctx context.Context, q *sqlitegen.Queries, claim profile.DraftClaim, experienceID int64, kind, source string, now int64) (int64, error) {
	var metric int64
	if claim.HasMetric {
		metric = 1
	}
	id, err := q.IntakeInsertClaim(ctx, sqlitegen.IntakeInsertClaimParams{
		Code: source + ":" + claim.Ref, ExperienceID: experienceID, Text: claim.Text,
		Title: nullable(claim.Label), Involvement: nullable(string(claim.Involvement)), HasMetric: metric, CreatedAt: now, UpdatedAt: now,
	})
	if err != nil {
		return 0, err
	}
	if err := q.IntakeSetClaimCode(ctx, sqlitegen.IntakeSetClaimCodeParams{Code: fmt.Sprintf(profile.ClaimCode, id), ID: id}); err != nil {
		return 0, err
	}
	excerpt := claim.Text
	if kind == string(profile.FromChat) {
		excerpt = claim.Quote
	}
	err = q.IntakeInsertSource(ctx, sqlitegen.IntakeInsertSourceParams{
		ClaimID: id, Kind: kind, Ref: source, Excerpt: nullable(excerpt), CreatedAt: now,
	})
	return id, err
}

func (s *Service) confirmRegistry(ctx context.Context, tx *sql.Tx, fields []profile.DraftField, source string) (written, conflicts int, err error) {
	if len(fields) == 0 {
		return 0, 0, nil
	}
	values, err := s.deps.Registry.ValuesTx(ctx, tx)
	if err != nil {
		return 0, 0, err
	}
	next := 0
	for key := range values {
		_, i, ok := registryField(key)
		if ok && i >= next {
			next = i + 1
		}
	}
	education := make(map[int]int)
	for _, field := range fields {
		if field.Skip {
			continue
		}
		def, idx, ok := registryField(field.Key)
		if !ok {
			return 0, 0, errors.New("草稿中有未知登记字段")
		}
		key := def.Key
		if idx >= 0 {
			num, exists := education[idx]
			if !exists {
				num = next
				next++
				education[idx] = num
			}
			key = fmt.Sprintf("edu[%d]%s", num, def.Key[len("edu[]"):])
		}
		if old, exists := values[key]; exists {
			if old != field.Value {
				conflicts++
			}
			continue
		}
		if err := s.deps.Registry.PutTx(ctx, tx, key, field.Value, source); err != nil {
			return 0, 0, err
		}
		values[key] = field.Value
		written++
	}
	return written, conflicts, nil
}
