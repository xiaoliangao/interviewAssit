package recommend

import (
	"cmp"
	"encoding/json"
	"maps"
	"slices"

	"cv/internal/jobs"
	"cv/internal/memory/ability"
	"cv/internal/profile"
	"cv/internal/store/sqlitegen"
)

type posting struct {
	sqlitegen.TargetRecommendJobsRow
	fields       jobs.JDFields
	category     string
	key          string
	stem         string
	words        []string
	terms        map[string]bool
	skills       map[string]bool
	hasSkillList bool
}

func newPosting(row sqlitegen.TargetRecommendJobsRow, matcher ability.Matcher) *posting {
	job := &posting{TargetRecommendJobsRow: row, key: directionKey(row.Title)}
	job.category = ability.Normalize(row.Category.String)
	if job.category == "" {
		job.category = ability.Normalize(jobs.Category(row.Title))
	}
	job.words = titleWords(row.Title)
	job.stem = titleStem(job.words)
	job.terms = make(map[string]bool, len(job.words))
	for _, word := range job.words {
		job.terms[word] = true
	}
	if row.JdFields.Valid && json.Unmarshal([]byte(row.JdFields.String), &job.fields) != nil {
		job.fields = jobs.JDFields{}
	}
	job.skills = make(map[string]bool)
	for _, skill := range job.fields.Skills {
		if ability.Normalize(skill) == "" {
			continue
		}
		job.hasSkillList = true
		for _, match := range matcher.Match(skill) {
			if match.Key != "" {
				job.skills[match.Key] = true
			}
		}
	}
	return job
}

type cluster struct {
	representative *posting
	jobs           []*posting
	label          string
	modelLabels    []string
}

func groupPostings(postings []*posting) []*cluster {
	groups := make(map[[2]string][]*cluster)
	var ordered []*cluster
	for _, job := range postings {
		if job.key != "" || job.JobType.String == "" || len(job.terms)+len(job.skills) == 0 {
			continue
		}
		bucket := [2]string{job.JobType.String, job.category}
		group := closestGroup(job, groups[bucket])
		if group == nil {
			group = &cluster{representative: job}
			groups[bucket] = append(groups[bucket], group)
			ordered = append(ordered, group)
		}
		group.jobs = append(group.jobs, job)
	}
	ordered = slices.DeleteFunc(ordered, func(group *cluster) bool {
		return !enoughJobs(group.jobs, group.representative.JobType.String)
	})
	for _, job := range postings {
		if job.key != "" || job.JobType.String != "" {
			continue
		}
		for _, kind := range []profile.JobType{profile.Campus, profile.Intern, profile.Social} {
			group := closestGroup(job, groups[[2]string{string(kind), job.category}])
			if group != nil {
				group.jobs = append(group.jobs, job)
			}
		}
	}
	for _, group := range ordered {
		local, safe := make(map[string]int), make(map[string]int)
		known := 0
		for _, job := range group.jobs {
			if job.JobType.String != "" {
				known++
				if label := localLabel(job); label != "" {
					local[label]++
				}
			}
			if label := modelTitle(job.words); label != "" {
				safe[label]++
			}
		}
		labels := topLabels(local)
		// 独占多数的标题干才足以在本机定名。
		if len(labels) > 0 && local[labels[0]]*2 > known {
			group.label = labels[0]
		}
		group.modelLabels = topLabels(safe)
	}
	return ordered
}

func closestGroup(job *posting, groups []*cluster) *cluster {
	var best *cluster
	bestScore := 0.0
	for _, group := range groups {
		score := postingSimilarity(job, group.representative)
		// 分组按代表岗位编号升序建立，平分时保留较早的代表。
		if score >= 0.55 && score > bestScore {
			best, bestScore = group, score
		}
	}
	return best
}

func postingSimilarity(a, b *posting) float64 {
	var sum, used float64
	for _, pair := range [][2]map[string]bool{{a.terms, b.terms}, {a.skills, b.skills}} {
		if len(pair[0]) == 0 || len(pair[1]) == 0 {
			continue
		}
		matches := 0
		for term := range pair[0] {
			if pair[1][term] {
				matches++
			}
		}
		sum += float64(matches) / float64(len(pair[0])+len(pair[1])-matches)
		used++
	}
	if used == 0 {
		return 0
	}
	return sum / used
}

func enoughJobs(postings []*posting, kind string) bool {
	ids, companies := make(map[int64]bool), make(map[int64]bool)
	for _, job := range postings {
		if job.JobType.String == kind {
			ids[job.ID], companies[job.CompanyID] = true, true
		}
	}
	return len(ids) >= 3 && len(companies) >= 2
}

type candidate struct {
	key, name string
	jobs      []*posting
}

func addCandidate(pool map[string]*candidate, key, name string, postings []*posting) {
	if item := pool[key]; item != nil {
		item.jobs = append(item.jobs, postings...)
		return
	}
	pool[key] = &candidate{key: key, name: name, jobs: slices.Clone(postings)}
}

func candidatePool(snapshot snapshot, target targetInput, labels map[int64]labelChoice) map[string]*candidate {
	pool := make(map[string]*candidate)
	kind := string(target.JobType)
	if node := graph[target.Key]; node != nil {
		for _, key := range node.Neighbors {
			addCandidate(pool, key, graph[key].Name, nil)
		}
	}
	knownDirections := make(map[string][]*posting)
	for _, job := range snapshot.postings {
		if job.key != "" && (job.JobType.String == kind || job.JobType.String == "") {
			knownDirections[job.key] = append(knownDirections[job.key], job)
		}
	}
	for key, postings := range knownDirections {
		if pool[key] != nil || enoughJobs(postings, kind) {
			addCandidate(pool, key, graph[key].Name, postings)
		}
	}
	for _, group := range snapshot.groups {
		if group.representative.JobType.String != kind {
			continue
		}
		key, name := "", group.label
		if choice, ok := labels[group.representative.ID]; ok {
			key, name = choice.Key, choice.Name
		}
		if name == "" {
			continue
		}
		if key == "" {
			key = directionKey(name)
		}
		if key == "" {
			key = customKey(name)
		} else if node := graph[key]; node != nil {
			name = node.Name
		}
		addCandidate(pool, key, name, group.jobs)
	}
	return pool
}

func sourceWeights(snapshot snapshot, target targetInput, labels map[int64]labelChoice) map[string]float64 {
	var related []*posting
	sourceStem := titleStem(titleWords(target.Name))
	for _, job := range snapshot.postings {
		if job.JobType.String != "" && job.JobType.String != string(target.JobType) {
			continue
		}
		if (job.key != "" && job.key == target.Key) || (graph[target.Key] == nil && job.stem != "" && job.stem == sourceStem) {
			related = append(related, job)
		}
	}
	for _, group := range snapshot.groups {
		if group.representative.JobType.String != string(target.JobType) {
			continue
		}
		if label, ok := labels[group.representative.ID]; ok && label.Key == target.Key {
			related = append(related, group.jobs...)
		} else if group.label != "" && customKey(group.label) == target.Key {
			related = append(related, group.jobs...)
		}
	}
	return skillWeights(target.Key, related, target.Confirmed)
}

func uniquePostings(list []*posting) []*posting {
	result := slices.Clone(list)
	slices.SortFunc(result, func(a, b *posting) int { return cmp.Compare(a.ID, b.ID) })
	return slices.CompactFunc(result, func(a, b *posting) bool { return a.ID == b.ID })
}

func skillWeights(key string, postings []*posting, confirmed []string) map[string]float64 {
	weights := make(map[string]float64)
	if node := graph[key]; node != nil {
		maps.Copy(weights, node.Skills)
	}
	frequency := make(map[string]int)
	withSkills := 0
	for _, job := range uniquePostings(postings) {
		if !job.hasSkillList {
			continue
		}
		withSkills++
		for skill := range job.skills {
			frequency[skill]++
		}
	}
	for skill, count := range frequency {
		weights[skill] = max(weights[skill], 2*float64(count)/float64(withSkills))
	}
	for _, skill := range confirmed {
		weights[skill] = max(weights[skill], 1)
	}
	return weights
}
