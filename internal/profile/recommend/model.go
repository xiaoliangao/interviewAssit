package recommend

import (
	"cmp"
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"slices"
	"strings"

	"cv/internal/core/llmcall"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/memory/ability"
	"cv/internal/tasks"
)

const (
	TaskKind      = string(llm.TaskTargetRecommend)
	promptVersion = "target-candidates-v1"
)

//go:embed prompt/target-candidates-v1.md
var modelPrompt string

//go:embed prompt/target-candidates-v1.schema.json
var modelSchema json.RawMessage

type modelTitleLabel struct {
	Ref   string `json:"ref"`
	Title string `json:"title"`
}

type modelPreset struct {
	Ref string `json:"ref"`
	Key string `json:"key"`
}

type modelGroup struct {
	ID        string            `json:"cluster_id"`
	Titles    []modelTitleLabel `json:"titles"`
	Skills    []string          `json:"skills"`
	Presets   []modelPreset     `json:"presets"`
	Neighbors []string          `json:"neighbor_keys"`
}

type labelSelection struct {
	GroupID string `json:"cluster_id"`
	NameRef string `json:"name_ref"`
}

type labelChoice struct {
	Key, Name string
}

type scopedChoice struct {
	representativeID int64
	labelChoice
}

type modelBatch struct {
	groups   []modelGroup
	choices  map[string]map[string]scopedChoice
	affected map[int64]bool
}

func buildBatch(data snapshot) modelBatch {
	batch := modelBatch{choices: make(map[string]map[string]scopedChoice), affected: make(map[int64]bool)}
	titles, presets := 0, 0
	weights := make(map[int64]map[string]float64, len(data.targets))
	for _, target := range data.targets {
		weights[target.ID] = sourceWeights(data, target, nil)
	}
	for _, group := range data.groups {
		if group.label != "" {
			continue
		}
		if len(batch.groups) >= 12 {
			break
		}
		representative := group.representative
		need := skillWeights("", group.jobs, nil)
		neighbors := make(map[string]bool)
		entry := modelGroup{
			ID: fmt.Sprintf("G%d", len(batch.groups)+1), Titles: []modelTitleLabel{}, Presets: []modelPreset{},
		}
		choices := make(map[string]scopedChoice)
		allow := func(candidate candidate) bool {
			allowed := false
			for _, target := range data.targets {
				if string(target.JobType) != representative.JobType.String || existingDirection(data, target.JobType, &candidate) {
					continue
				}
				overlap, _ := skillOverlap(weights[target.ID], skillWeights(candidate.key, group.jobs, nil))
				if overlap < 0.15 && !areNeighbors(target.Key, candidate.key) {
					continue
				}
				prefs, excludes := effectiveTarget(target)
				if directionExcluded(&candidate, excludes) {
					continue
				}
				market := scoreJobs(group.jobs, target.JobType, prefs, excludes)
				if market.typed == market.hard {
					continue
				}
				if node := graph[target.Key]; node != nil {
					for _, key := range node.Neighbors {
						neighbors[key] = true
					}
				}
				batch.affected[target.ID] = true
				allowed = true
			}
			return allowed
		}
		for _, title := range group.modelLabels {
			if len(entry.Titles) == 3 {
				break
			}
			if slices.ContainsFunc(data.targets, func(target targetInput) bool {
				return graph[target.Key] == nil && ability.Normalize(title) == ability.Normalize(target.Name)
			}) {
				continue
			}
			key, name := directionKey(title), title
			if key == "" {
				key = customKey(title)
			} else {
				name = graph[key].Name
			}
			if !allow(candidate{key: key, name: name}) {
				continue
			}
			titles++
			ref := fmt.Sprintf("T%d", titles)
			entry.Titles = append(entry.Titles, modelTitleLabel{ref, title})
			choices[ref] = scopedChoice{representative.ID, labelChoice{key, name}}
		}
		for _, key := range slices.Sorted(maps.Keys(graph)) {
			node := graph[key]
			relation, _ := skillOverlap(need, node.Skills)
			if relation < 0.15 && !slices.ContainsFunc(group.modelLabels, func(title string) bool { return directionKey(title) == key }) {
				continue
			}
			if !allow(candidate{key: key, name: node.Name}) {
				continue
			}
			presets++
			ref := fmt.Sprintf("P%d", presets)
			entry.Presets = append(entry.Presets, modelPreset{ref, key})
			choices[ref] = scopedChoice{representative.ID, labelChoice{key, node.Name}}
		}
		if len(choices) == 0 {
			continue
		}
		entry.Skills = slices.Sorted(maps.Keys(need))
		entry.Skills = slices.DeleteFunc(entry.Skills, func(key string) bool {
			_, public := catalog[key]
			return !public
		})
		slices.SortStableFunc(entry.Skills, func(a, b string) int {
			return cmp.Compare(need[b], need[a])
		})
		entry.Skills = append([]string{}, entry.Skills[:min(len(entry.Skills), 8)]...)
		entry.Neighbors = append([]string{}, slices.Sorted(maps.Keys(neighbors))...)
		batch.groups = append(batch.groups, entry)
		batch.choices[entry.ID] = choices
	}
	return batch
}

func (batch modelBatch) checkedLabels(selections []labelSelection) ([]labelSelection, map[int64]labelChoice) {
	valid := make([]labelSelection, 0, len(selections))
	labels := make(map[int64]labelChoice)
	for _, item := range selections {
		choice, ok := batch.choices[item.GroupID][item.NameRef]
		if !ok {
			continue
		}
		if _, duplicate := labels[choice.representativeID]; duplicate {
			continue
		}
		labels[choice.representativeID] = choice.labelChoice
		valid = append(valid, item)
	}
	return valid, labels
}

func (s *Service) chooseLabels(ctx context.Context, task tasks.Task, batch modelBatch) ([]labelSelection, bool) {
	payload, err := json.Marshal(struct {
		Groups []modelGroup `json:"groups"`
	}{batch.groups})
	if err != nil {
		return nil, false
	}
	result, err := s.deps.Caller.Call(ctx, llmcall.Request{
		Scope: redact.Scope{Kind: redact.ScopeTask, ID: task.ID}, Background: true,
		Call: llm.CallRequest{
			Task: llm.TaskTargetRecommend, PromptVersion: promptVersion, SystemPrompt: modelPrompt,
			OutputSchema: modelSchema, NoRetry: true, TaskID: &task.ID, TraceID: task.TraceID, MaxTokens: 600,
			Messages: []llm.Message{{Role: llm.RoleUser, Parts: []llm.Part{{Text: string(payload)}}}},
		},
	})
	if err != nil {
		return nil, false
	}
	var output struct {
		Candidates []labelSelection `json:"candidates"`
	}
	dec := json.NewDecoder(strings.NewReader(string(result.JSON)))
	dec.DisallowUnknownFields()
	if dec.Decode(&output) != nil || dec.Decode(new(any)) != io.EOF || output.Candidates == nil || len(output.Candidates) > 12 {
		return nil, false
	}
	valid, _ := batch.checkedLabels(output.Candidates)
	return valid, len(valid) > 0 || len(output.Candidates) == 0
}
