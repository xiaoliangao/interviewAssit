package recommend

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"cv/internal/memory"
	"cv/internal/memory/ability"
	"cv/internal/profile"
	"cv/internal/store/sqlitegen"
)

const algorithmVersion = "recommend-v1"

type memoryInput struct {
	ID      int64
	Attr    memory.Attr
	Content string
}

type targetInput struct {
	ID         int64
	Name       string
	Key        string
	JobType    profile.JobType
	Prefs      map[string]any
	Confirmed  []string
	Disabled   []string
	Signals    map[string]ability.SkillSignal
	Claims     map[string]Reference
	Aliases    []ability.Alias
	SkillNames map[string]string
	memories   []memoryInput
}

type snapshot struct {
	targets     []targetInput
	claims      []sqlitegen.Claim
	jobRows     []sqlitegen.TargetRecommendJobsRow
	postings    []*posting
	groups      []*cluster
	currentID   int64
	fingerprint string
	day         string
}

func readLocalSnapshot(ctx context.Context, q *sqlitegen.Queries, now time.Time) (snapshot, error) {
	data := snapshot{day: now.Format(time.DateOnly)}
	targets, err := q.ProfileTargets(ctx)
	if err != nil || len(targets) == 0 {
		return data, err
	}
	data.currentID = targets[0].ID
	raw, err := q.GetSetting(ctx, "profile.current_target")
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return data, err
	}
	if err == nil {
		var selected int64
		if err := json.Unmarshal([]byte(raw), &selected); err != nil {
			return data, err
		}
		if slices.ContainsFunc(targets, func(row sqlitegen.ProfileTargetsRow) bool { return row.ID == selected }) {
			data.currentID = selected
		}
	}

	data.claims, err = q.ProfileClaims(ctx)
	if err != nil {
		return data, err
	}
	data.jobRows, err = q.TargetRecommendJobs(ctx, sqlitegen.TargetRecommendJobsParams{
		WindowStart: now.AddDate(0, 0, -90).UnixMilli(), NowMs: now.UnixMilli(),
	})
	if err != nil {
		return data, err
	}
	for _, row := range targets {
		target, err := readTarget(ctx, q, row)
		if err != nil {
			return data, err
		}
		data.targets = append(data.targets, target)
	}
	return data, nil
}

func (s *Service) completeSnapshot(ctx context.Context, data *snapshot, now time.Time) error {
	if len(data.targets) == 0 {
		return nil
	}
	var memoryVersions [][]memoryInput
	jobAliases := slices.Clone(publicSkillAliases)
	for i := range data.targets {
		target := &data.targets[i]
		var err error
		if s.deps.Abilities != nil {
			target.Signals, err = s.deps.Abilities.SkillSignals(ctx, target.ID)
			if err != nil {
				return err
			}
		}
		if s.deps.Memory != nil {
			target.memories, err = s.preferences(ctx, *target, now)
			if err != nil {
				return err
			}
		}
		target.matchClaims(data.claims)
		memoryVersions = append(memoryVersions, target.memories)
		jobAliases = append(jobAliases, target.Aliases...)
	}
	jobMatcher := ability.NewMatcher(jobAliases)
	for _, row := range data.jobRows {
		data.postings = append(data.postings, newPosting(row, jobMatcher))
	}
	slices.SortFunc(data.postings, func(a, b *posting) int { return cmp.Compare(a.ID, b.ID) })
	data.groups = groupPostings(data.postings)
	type claimInput struct {
		ID                int64
		Code, Title, Text string
	}
	claimInputs := make([]claimInput, 0, len(data.claims))
	for _, claim := range data.claims {
		claimInputs = append(claimInputs, claimInput{claim.ID, claim.Code, ability.Normalize(claim.Title.String), ability.Normalize(claim.Text)})
	}
	slices.SortFunc(claimInputs, func(a, b claimInput) int { return cmp.Compare(a.ID, b.ID) })
	fingerprint, err := digest(struct {
		Algorithm, Catalog, Prompt string
		Graph                      json.RawMessage
		PublicAliases              []ability.Alias
		Targets                    []targetInput
		Memories                   [][]memoryInput
		Claims                     []claimInput
		Jobs                       []sqlitegen.TargetRecommendJobsRow
	}{algorithmVersion, ability.CatalogVersion, promptVersion, graphJSON, publicSkillAliases, data.targets, memoryVersions, claimInputs, data.jobRows})
	data.fingerprint = fingerprint
	return err
}

func digest(input any) (string, error) {
	raw, err := json.Marshal(input)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", sha256.Sum256(raw)), nil
}

func readTarget(ctx context.Context, q *sqlitegen.Queries, row sqlitegen.ProfileTargetsRow) (targetInput, error) {
	target := targetInput{ID: row.ID, Name: row.Name, JobType: profile.JobType(row.JobType), Key: directionKey(row.Name),
		Claims: make(map[string]Reference), SkillNames: make(map[string]string)}
	if target.Key == "" {
		target.Key = customKey(row.Name)
	}
	decoder := json.NewDecoder(strings.NewReader(row.Prefs))
	decoder.UseNumber()
	if err := decoder.Decode(&target.Prefs); err != nil {
		return target, err
	}
	skills, err := q.AbilityTargetSkills(ctx, row.ID)
	if err != nil {
		return target, err
	}
	for _, skill := range skills {
		if skill.DisabledAt.Valid {
			target.Disabled = append(target.Disabled, skill.SkillKey)
			continue
		}
		if skill.RubricVersion == 0 {
			continue
		}
		target.Confirmed = append(target.Confirmed, skill.SkillKey)
		target.SkillNames[skill.SkillKey] = skill.Name
		var synonyms []string
		if err := json.Unmarshal([]byte(skill.Synonyms), &synonyms); err != nil {
			return target, err
		}
		target.Aliases = append(target.Aliases, ability.Alias{Key: skill.SkillKey, Terms: append(synonyms, skill.Name)})
	}
	slices.Sort(target.Confirmed)
	slices.Sort(target.Disabled)
	return target, nil
}

func (target *targetInput) matchClaims(claims []sqlitegen.Claim) {
	matcher := ability.NewMatcher(append(slices.Clone(publicSkillAliases), target.Aliases...))
	for _, claim := range claims {
		for _, match := range matcher.Match(claim.Title.String + " " + claim.Text) {
			if match.Key != "" && !slices.Contains(target.Disabled, match.Key) {
				if found, ok := target.Claims[match.Key]; !ok || claim.ID < found.ID {
					target.Claims[match.Key] = Reference{Kind: "claim", ID: claim.ID, Label: claim.Code}
				}
			}
		}
	}
}

func (data snapshot) target(id int64) (targetInput, bool) {
	if id == 0 {
		id = data.currentID
	}
	for _, target := range data.targets {
		if target.ID == id {
			return target, true
		}
	}
	return targetInput{}, false
}

func (s *Service) preferences(ctx context.Context, target targetInput, now time.Time) ([]memoryInput, error) {
	var result []memoryInput
	for _, attr := range []memory.Attr{memory.PrefCity, memory.PrefWork, memory.PrefCompanyExclude} {
		rows, err := s.deps.Memory.Existing(ctx, attr, target.ID)
		if err != nil {
			return nil, err
		}
		for _, row := range rows {
			if row.Status != memory.Active || row.SupersededAt != nil || row.TargetID != 0 && row.TargetID != target.ID ||
				!slices.Contains(row.Uses, memory.UseRank) ||
				row.ValidFrom != nil && row.ValidFrom.After(now) || row.ValidTo != nil && row.ValidTo.Before(now) ||
				!preferenceApplies(row.Condition, target.JobType) {
				continue
			}
			result = append(result, memoryInput{ID: row.ID, Attr: attr, Content: strings.TrimSpace(row.Content)})
		}
	}
	slices.SortFunc(result, func(a, b memoryInput) int { return cmp.Compare(a.ID, b.ID) })
	return result, nil
}

func preferenceApplies(condition string, kind profile.JobType) bool {
	switch ability.Normalize(condition) {
	case "":
		return true
	case "仅实习", "只看实习", "实习", "实习时", "intern":
		return kind == profile.Intern
	case "仅校招", "只看校招", "校招", "校招时", "campus":
		return kind == profile.Campus
	case "仅社招", "只看社招", "社招", "社招时", "social":
		return kind == profile.Social
	}
	return false
}

func targetStrings(value any) []string {
	var list []string
	items, _ := value.([]any)
	for _, item := range items {
		if text, ok := item.(string); ok && strings.TrimSpace(text) != "" {
			list = append(list, strings.TrimSpace(text))
		}
	}
	return list
}

func effectiveTarget(target targetInput) (map[string]any, []string) {
	prefs := maps.Clone(target.Prefs)
	if prefs == nil {
		prefs = map[string]any{}
	}
	exclusions := targetStrings(prefs["excludes"])
	if note, ok := prefs["company_note"].(string); ok {
		exclusions = append(exclusions, exclusionClauses(note)...)
	}
	explicitExclusions := len(exclusions) > 0
	explicitCities := len(targetStrings(prefs["cities"])) > 0
	var cities []string
	for _, row := range target.memories {
		switch row.Attr {
		case memory.PrefCity:
			if !explicitCities {
				cities = append(cities, memoryCities(row.Content)...)
			}
		case memory.PrefCompanyExclude:
			if !explicitExclusions && row.Content != "" {
				exclusions = append(exclusions, row.Content)
			}
		case memory.PrefWork:
			if !explicitExclusions {
				exclusions = append(exclusions, exclusionClauses(row.Content)...)
			}
		}
	}
	if len(cities) > 0 {
		prefs["cities"] = cities
	}
	return prefs, exclusions
}

func exclusionClauses(content string) []string {
	var result []string
	for _, clause := range strings.FieldsFunc(content, func(r rune) bool { return strings.ContainsRune("；;。\n", r) }) {
		clause = strings.TrimSpace(clause)
		if slices.ContainsFunc([]string{"不做", "不想做", "不想去", "不接受", "不考虑", "排除", "拒绝", "避开", "不要"}, func(prefix string) bool {
			return strings.HasPrefix(clause, prefix)
		}) {
			result = append(result, clause)
		}
	}
	return result
}

func memoryCities(content string) []string {
	content = strings.TrimSpace(content)
	for _, prefix := range []string{"意向城市", "期望城市", "求职城市", "城市限", "城市", "优先考虑", "优先", "只考虑", "只看", "希望去", "希望在"} {
		if value, ok := strings.CutPrefix(content, prefix); ok {
			content = strings.TrimLeft(value, " ：:")
			break
		}
	}
	content = strings.TrimRight(content, " 。")
	content = strings.NewReplacer("以及", "、", "或者", "、", "和", "、", "或", "、").Replace(content)
	parts := strings.FieldsFunc(content, func(r rune) bool { return strings.ContainsRune("、,，/／", r) })
	for i, part := range parts {
		part = strings.TrimSuffix(strings.TrimSpace(part), "市")
		if !slices.Contains(titleLocations, part) {
			return nil
		}
		parts[i] = part
	}
	return parts
}
