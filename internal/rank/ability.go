package rank

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"math"
	"slices"

	"cv/internal/jobs"
	"cv/internal/memory/ability"
	"cv/internal/store/sqlitegen"
)

var gradeScore = map[string]int{"A": 95, "B": 80, "C": 60, "D": 40, "E": 20}

func (s *Service) applyAbility(ctx context.Context, targetID int64, terms []string, detail *jobs.ScoreDetail) error {
	if len(terms) == 0 || detail.Summary || len(detail.Excluded) > 0 {
		return nil
	}
	return s.db.ReadTx(ctx, func(tx *sql.Tx) error {
		matcher, grades, err := ability.ReadCurrentGradeIndex(ctx, sqlitegen.New(tx), targetID)
		if errors.Is(err, ability.ErrNoTarget) {
			return nil
		}
		if err != nil {
			return err
		}
		for i, dim := range detail.Resume {
			if dim.Key != "skills" {
				continue
			}
			dim = mixAbility(dim, terms, matcher, grades)
			detail.Resume[i] = dim
			for _, code := range dim.Claims {
				if !slices.Contains(detail.Claims, code) {
					detail.Claims = append(detail.Claims, code)
				}
			}
			break
		}
		return nil
	})
}

func mixAbility(base jobs.Dimension, terms []string, matcher ability.Matcher, grades map[string]ability.CurrentGrade) jobs.Dimension {
	required := make(map[string]bool)
	unknown := make(map[string]bool)
	for _, term := range terms {
		term = ability.Normalize(term)
		if term == "" {
			continue
		}
		resolved := false
		unresolved := false
		for _, match := range matcher.Match(term) {
			if match.Key == "" {
				unresolved = true
				continue
			}
			required[match.Key] = true
			resolved = true
		}
		if !resolved || unresolved {
			unknown[term] = true
		}
	}
	total := len(required) + len(unknown)
	var sum int
	var refs []jobs.AbilityRef
	claims := slices.Clone(base.Claims)
	for key := range required {
		grade := grades[key]
		score, ok := gradeScore[grade.Grade]
		if !ok || grade.ID <= 0 || grade.SkillID <= 0 {
			continue
		}
		sum += score
		refs = append(refs, jobs.AbilityRef{GradeID: grade.ID, SkillID: grade.SkillID, Grade: grade.Grade, Claims: grade.ClaimCodes})
	}
	if len(refs) == 0 || base.Score == nil && 2*len(refs) < total {
		return base
	}
	slices.SortFunc(refs, func(a, b jobs.AbilityRef) int { return cmp.Compare(a.SkillID, b.SkillID) })
	for _, ref := range refs {
		for _, code := range ref.Claims {
			if !slices.Contains(claims, code) {
				claims = append(claims, code)
			}
		}
	}
	result := float64(sum) / float64(len(refs))
	if base.Score != nil {
		share := float64(len(refs)) / (2 * float64(total))
		result = (1-share)*float64(*base.Score) + share*result
	}
	rounded := int(math.Round(result))
	if rounded >= 70 && len(claims) == 0 {
		return base
	}
	return jobs.Dimension{Key: base.Key, Score: &rounded, Claims: claims, AbilityRefs: refs,
		Reason:   "根据该方向的现行能力档位补充技能分。",
		Original: &jobs.OriginalDimension{Score: base.Score, Claims: base.Claims, Reason: base.Reason}}
}
