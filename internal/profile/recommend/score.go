package recommend

import (
	"cmp"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"slices"
	"strings"

	"cv/internal/jobs"
	"cv/internal/profile"
)

type rankedItem struct {
	Item
	jobCount int
}

func rank(data snapshot, source targetInput, choices map[int64]labelChoice) []Item {
	pool := candidatePool(data, source, choices)
	sourceSkills := sourceWeights(data, source, choices)
	prefs, exclusions := effectiveTarget(source)
	var ranked []rankedItem
	for _, item := range pool {
		if existingDirection(data, source.JobType, item) || directionExcluded(item, exclusions) {
			continue
		}
		weights := skillWeights(item.key, item.jobs, nil)
		overlap, shared := skillOverlap(sourceSkills, weights)
		adjacent := areNeighbors(source.Key, item.key)
		if !adjacent && overlap < 0.15 {
			continue
		}
		market := scoreJobs(item.jobs, source.JobType, prefs, exclusions)
		if market.typed > 0 && market.typed == market.hard {
			continue
		}
		evidence, claim, claimSkill := scoreEvidence(source, weights)
		for i, key := range shared {
			shared[i] = skillName(source, key)
		}
		reasons, refs := reasonsFor(source, adjacent, shared, evidence, claim, claimSkill, market)
		ranked = append(ranked, rankedItem{Item: Item{
			Key: item.key, Name: item.name, JobType: source.JobType, SourceTargetID: source.ID,
			SharedSkills: shared, Reasons: reasons, Refs: refs,
			Score:   recommendationScore(overlap, evidence, market),
			Prefill: Prefill{Name: item.name, JobType: source.JobType, Prefs: prefillPrefs(source)},
		}, jobCount: len(market.eligible)})
	}
	slices.SortFunc(ranked, func(a, b rankedItem) int {
		return cmp.Or(cmp.Compare(b.Score, a.Score), cmp.Compare(b.jobCount, a.jobCount),
			cmp.Compare(len(b.SharedSkills), len(a.SharedSkills)), cmp.Compare(a.Key, b.Key))
	})
	items := make([]Item, 0, min(len(ranked), 3))
	for _, item := range ranked[:min(len(ranked), 3)] {
		items = append(items, item.Item)
	}
	return items
}

func existingDirection(data snapshot, kind profile.JobType, item *candidate) bool {
	for _, target := range data.targets {
		if target.JobType == kind && (target.Key == item.key || customKey(target.Name) == customKey(item.name)) {
			return true
		}
	}
	return false
}

func directionExcluded(item *candidate, exclusions []string) bool {
	names := []string{item.name}
	if node := graph[item.key]; node != nil {
		names = append(names, node.Aliases...)
	}
	return jobs.ExcludesTarget(exclusions, nil, strings.Join(names, "。"))
}

func areNeighbors(a, b string) bool {
	node := graph[a]
	return node != nil && slices.Contains(node.Neighbors, b)
}

func skillOverlap(a, b map[string]float64) (float64, []string) {
	keys := append(slices.Collect(maps.Keys(a)), slices.Collect(maps.Keys(b))...)
	slices.Sort(keys)
	shared := make([]string, 0)
	var intersection, total float64
	for _, skill := range slices.Compact(keys) {
		total += max(a[skill], b[skill])
		weight := min(a[skill], b[skill])
		if weight > 0 {
			intersection += weight
			shared = append(shared, skill)
		}
	}
	slices.SortFunc(shared, func(x, y string) int {
		return cmp.Or(cmp.Compare(min(a[y], b[y]), min(a[x], b[x])), cmp.Compare(x, y))
	})
	if total == 0 {
		return 0, shared
	}
	return intersection / total, shared
}

func scoreEvidence(source targetInput, need map[string]float64) (float64, Reference, string) {
	var total, weighted, best float64
	var reference Reference
	var skillKey string
	for _, skill := range slices.Sorted(maps.Keys(need)) {
		weight := need[skill]
		total += weight
		if slices.Contains(source.Disabled, skill) {
			continue
		}
		signal := source.Signals[skill]
		claim := source.Claims[skill]
		value := 0.0
		if signal.Grade != nil {
			switch *signal.Grade {
			case "A":
				value = 1
			case "B":
				value = 0.8
			case "C":
				value = 0.6
			case "D":
				value = 0.4
			case "E":
				value = 0.2
			}
		}
		if value == 0 && signal.VerifiedCode {
			value = 0.6
		}
		if value == 0 && (signal.ConfirmedClaim || claim.ID != 0) {
			value = 0.4
		}
		contribution := weight * value
		weighted += contribution
		if claim.ID != 0 && contribution > best {
			best, reference, skillKey = contribution, claim, skill
		}
	}
	if total == 0 {
		return 0, reference, skillKey
	}
	return weighted / total, reference, skillKey
}

type marketScore struct {
	typed, hard, soft, known int
	eligible                 []*posting
}

func scoreJobs(postings []*posting, kind profile.JobType, prefs map[string]any, exclusions []string) marketScore {
	var score marketScore
	for _, job := range uniquePostings(postings) {
		if job.JobType.String != string(kind) {
			continue
		}
		score.typed++
		employers := []string{job.Company}
		var aliases []string
		if json.Unmarshal([]byte(job.CompanyAliases), &aliases) == nil {
			employers = append(employers, aliases...)
		}
		excluded := jobs.ExcludesTarget(exclusions, employers, job.Title+"。"+job.JdText.String)
		match := jobs.CompareTarget(kind, job.fields, job.City.String, prefs, excluded)
		if match.Known > 0 {
			score.known++
		}
		if len(match.Hard) > 0 {
			score.hard++
			continue
		}
		if len(match.Soft) > 0 {
			score.soft++
		}
		score.eligible = append(score.eligible, job)
	}
	slices.SortFunc(score.eligible, func(a, b *posting) int {
		return cmp.Or(cmp.Compare(b.FetchedAt, a.FetchedAt), cmp.Compare(b.ID, a.ID))
	})
	return score
}

func recommendationScore(overlap, evidence float64, market marketScore) float64 {
	volume := min(1, math.Log1p(float64(len(market.eligible)))/math.Log(21))
	fit := 0.5
	if market.known > 0 {
		fit = 1 - (float64(market.hard)+0.5*float64(market.soft))/float64(market.known)
	}
	return 45*overlap + 30*evidence + 15*volume + 10*fit
}

func reasonsFor(source targetInput, adjacent bool, shared []string, evidence float64, claim Reference, claimSkill string, market marketScore) ([]string, []Reference) {
	reasons := make([]string, 0, 4)
	refs := make([]Reference, 0, 3)
	// 共用能力的名单由界面和工具单独列出（shared_skills），理由里只写关系和数量（12-01 改，原来重复列名）
	relationship := "与" + source.Name
	if adjacent {
		relationship += "相邻，"
	}
	if len(shared) == 0 {
		reasons = append(reasons, relationship+"共用能力未知。")
	} else {
		reasons = append(reasons, fmt.Sprintf("%s共用 %d 项能力。", relationship, len(shared)))
	}
	if claim.ID != 0 {
		reasons = append(reasons, fmt.Sprintf("已确认要点 %s 涉及 %s。", claim.Label, skillName(source, claimSkill)))
		refs = append(refs, claim)
	} else if evidence == 0 {
		reasons = append(reasons, "这些能力尚无个人证据。")
	}
	if len(market.eligible) > 0 {
		reasons = append(reasons, fmt.Sprintf("近 90 天已收录 %d 个未发现硬冲突的相关%s岗位。", len(market.eligible), jobTypeLabel(source.JobType)))
		for _, job := range market.eligible[:min(len(market.eligible), 3-len(refs))] {
			refs = append(refs, Reference{Kind: "job", ID: job.ID, Label: job.Title})
		}
	} else {
		reasons = append(reasons, fmt.Sprintf("近 90 天未收录可投递的相关%s岗位。", jobTypeLabel(source.JobType)))
	}
	switch {
	case market.hard > 0:
		reasons = append(reasons, fmt.Sprintf("%d 个岗位有明确的目标冲突。", market.hard))
	case market.soft > 0:
		reasons = append(reasons, fmt.Sprintf("%d 个岗位的薪资区间与期望无交集。", market.soft))
	}
	if market.typed > market.known {
		reasons = append(reasons, "部分岗位的目标条件未知。")
	}
	return reasons, refs
}

func skillName(source targetInput, key string) string {
	if name := source.SkillNames[key]; name != "" {
		return name
	}
	if item, found := catalog[key]; found {
		return item.Name
	}
	return key
}

func jobTypeLabel(kind profile.JobType) string {
	switch kind {
	case profile.Intern:
		return "实习"
	case profile.Campus:
		return "校招"
	default:
		return "社招"
	}
}

func prefillPrefs(source targetInput) map[string]any {
	prefs := make(map[string]any)
	for _, key := range []string{"cities", "start_date", "salary", "daily_pay", "intern_months", "days_per_week"} {
		if value, found := source.Prefs[key]; found && value != nil {
			if (key == "salary" && source.JobType == profile.Intern) ||
				((key == "daily_pay" || key == "intern_months" || key == "days_per_week") && source.JobType != profile.Intern) {
				continue
			}
			if (key == "cities" && len(targetStrings(value)) == 0) || (key == "start_date" && value == "") {
				continue
			}
			prefs[key] = value
		}
	}
	return prefs
}
