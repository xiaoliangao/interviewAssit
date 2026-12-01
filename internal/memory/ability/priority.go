package ability

import (
	"cmp"
	"context"
	"database/sql"
	"slices"
	"time"

	"cv/internal/store/sqlitegen"
)

type companyRole struct {
	company int64
	role    string
}

type demand struct {
	count  int
	weight float64
}

type targetDemand struct {
	skills    map[string]demand
	questions map[int64]demand
	jobs      map[string]int
}

func interviewWeight(now time.Time, nextAt int64) float64 {
	if nextAt == 0 {
		return 1
	}
	hours := time.UnixMilli(nextAt).Sub(time.UnixMilli(now.UnixMilli())).Hours()
	if hours < 0 || hours > 168 {
		return 1
	}
	return 1 + (168-hours)/168
}

func readDemand(ctx context.Context, q *sqlitegen.Queries, targetID int64, target assessmentTarget, now time.Time) (targetDemand, error) {
	out := targetDemand{skills: map[string]demand{}, questions: map[int64]demand{}, jobs: map[string]int{}}
	apps, err := q.LibraryApplicationRows(ctx, sqlitegen.LibraryApplicationRowsParams{
		TargetID: targetID, NowMs: sql.NullInt64{Int64: now.UnixMilli(), Valid: true},
	})
	if err != nil {
		return out, err
	}
	byApp := make(map[int64]companyRole, len(apps))
	nextByRole := make(map[companyRole]int64)
	for _, app := range apps {
		key := companyRole{app.CompanyID, app.Role}
		byApp[app.ID] = key
		next, exists := nextByRole[key]
		if !exists || app.NextInterviewAt != 0 && (next == 0 || app.NextInterviewAt < next) {
			nextByRole[key] = app.NextInterviewAt
		}
	}
	rows, err := q.LibraryAbilityMentions(ctx, sqlitegen.LibraryAbilityMentionsParams{
		TargetID: targetID, Since: now.AddDate(0, 0, -180).UnixMilli(), NowMs: now.UnixMilli(),
	})
	if err != nil {
		return out, err
	}
	assigned := make(map[int64][]string)
	for _, skill := range target.skills {
		if skill.Disabled || skill.RubricVersion <= 0 {
			continue
		}
		for _, questionID := range target.practiceQuestionIDs(skill) {
			assigned[questionID] = appendKey(assigned[questionID], skill.Key)
		}
	}
	for _, row := range rows {
		role := companyRole{row.CompanyID.Int64, row.Role.String}
		if row.ApplicationID.Valid {
			role = byApp[row.ApplicationID.Int64]
		} else if _, ok := nextByRole[role]; !ok {
			role = companyRole{row.NoteCompanyID, row.NoteRole}
		}
		weight := interviewWeight(now, nextByRole[role])
		out.questions[row.QuestionID] = out.questions[row.QuestionID].mention(weight)
		keys := matchedKeys(target.matcher, row.Text)
		for _, key := range assigned[row.QuestionID] {
			keys = appendKey(keys, key)
		}
		for _, key := range keys {
			out.skills[key] = out.skills[key].mention(weight)
		}
	}
	jobs, err := q.AbilityPriorityJobs(ctx, targetID)
	if err != nil {
		return out, err
	}
	seen := make(map[companyRole][]string)
	for _, job := range jobs {
		role := companyRole{job.CompanyID, job.Title}
		for _, term := range jobTerms(job.JdFields) {
			for _, key := range matchedKeys(target.matcher, term) {
				if !slices.Contains(seen[role], key) {
					seen[role] = append(seen[role], key)
					out.jobs[key]++
				}
			}
		}
	}
	return out, nil
}

func matchedKeys(matcher Matcher, text string) []string {
	var keys []string
	for _, match := range matcher.Match(text) {
		if match.Key != "" && !slices.Contains(keys, match.Key) {
			keys = append(keys, match.Key)
		}
	}
	return keys
}

func (d demand) mention(weight float64) demand {
	return demand{count: d.count + 1, weight: d.weight + weight}
}

func fillPriority(item *Item, demand targetDemand, key string) {
	skill := demand.skills[key]
	item.Mentions = skill.count
	item.AppliedJobs = demand.jobs[key]
	if item.Grade == nil {
		item.Priority = skill.weight
		return
	}
	index := slices.Index(grades[:], *item.Grade)
	item.Priority = skill.weight * float64(max(0, index-1))
}

func comparePriority(a, b Item) int {
	return cmp.Or(cmp.Compare(b.Priority, a.Priority), cmp.Compare(b.Mentions, a.Mentions), cmp.Compare(a.SkillID, b.SkillID))
}
