package agent

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"

	"cv/internal/agent/agentapi"
	"cv/internal/llm/redact"
	"cv/internal/memory/ability"
	"cv/internal/profile"
	"cv/internal/profile/recommend"
)

type AbilityReader interface {
	List(context.Context, int64) (ability.ListResult, error)
	Detail(context.Context, int64, int64) (ability.DetailResult, error)
}

type RecommendationReader interface {
	Read(context.Context, int64) (recommend.Result, error)
}

func abilityGetTool(id map[string]any) tool {
	return tool{
		definition: definition(agentapi.AbilityGet,
			"用户问能力档位、标准、评估依据或提升建议时，读取已有能力记录。省略 target_id 即当前求职方向，只填其他工具返回过的方向编号，不要猜；默认全部分组，每页 12 条，offset 从 0 开始。"+
				"指定 skill_id 时只读该方向的一项，不同时传 group、limit 或 offset。只读，不启动起草、评估或练习。",
			map[string]any{
				"target_id": id,
				"skill_id":  id,
				"group":     map[string]any{"type": "string", "enum": []any{"improve", "strength", "missing"}},
				"limit":     map[string]any{"type": "integer", "minimum": 1, "maximum": 20},
				"offset":    map[string]any{"type": "integer", "minimum": 0},
			}, nil),
		parallel: true, rerun: true,
		available: func(d Deps) bool { return d.Ability != nil },
		run:       abilityGet,
	}
}

func targetsRecommendTool(id map[string]any) tool {
	return tool{
		definition: definition(agentapi.TargetsRecommend,
			"用户问相近或可考虑的求职方向时，读取与目标页同一份相关方向推荐。省略 target_id 即当前方向，只填其他工具返回过的方向编号，不要猜。只读，模型结果未就绪时使用本机结果。"+
				"用户选中推荐项并要求新建时，改用 propose.change 提出 create.target 确认卡片，name 和 job_type 取所选推荐项。",
			map[string]any{"target_id": id}, nil),
		parallel: true, rerun: true,
		available: func(d Deps) bool { return d.Recommendations != nil },
		run:       targetsRecommend,
	}
}

type abilityToolArgs struct {
	TargetID int64  `json:"target_id"`
	SkillID  int64  `json:"skill_id"`
	Group    string `json:"group"`
	Limit    *int64 `json:"limit"`
	Offset   *int64 `json:"offset"`
}

type abilityToolResult struct {
	State    string            `json:"state"`
	TargetID int64             `json:"target_id"`
	Items    []abilityToolItem `json:"items"`
	HasMore  bool              `json:"has_more"`
}

type abilityToolItem struct {
	SkillID          int64                   `json:"skill_id"`
	Name             string                  `json:"name"`
	Group            string                  `json:"group"`
	Grade            *string                 `json:"grade"`
	AssessmentState  string                  `json:"assessment_state"`
	Mentions         int                     `json:"mentions"`
	CurrentCriterion string                  `json:"current_criterion"`
	NextCriterion    string                  `json:"next_criterion"`
	Refs             []abilityToolRef        `json:"refs"`
	Suggestions      []abilityToolSuggestion `json:"suggestions"`
}

type abilityToolRef struct {
	Kind     string `json:"kind"`
	ID       int64  `json:"id"`
	SubIndex int    `json:"sub_index"`
}

type abilityToolSuggestion struct {
	Kind         string `json:"kind"`
	Title        string `json:"title"`
	Grade        string `json:"grade"`
	Criterion    string `json:"criterion"`
	Deliverable  string `json:"deliverable,omitempty"`
	Verification string `json:"verification,omitempty"`
}

func abilityGet(ctx context.Context, a *Agent, call invocation) (toolOutput, error) {
	var args abilityToolArgs
	if err := json.Unmarshal(call.Args, &args); err != nil {
		return toolOutput{}, &invalidToolArguments{err}
	}
	if args.SkillID != 0 && (args.Group != "" || args.Limit != nil || args.Offset != nil) {
		return toolOutput{}, &invalidToolArguments{errors.New("指定能力项时不能同时指定分组或分页")}
	}
	list, err := a.deps.Ability.List(ctx, args.TargetID)
	// 模型常自己猜方向编号（12-01 实测在没有方向时传了 1）：编号不存在就按当前方向再读一次，
	// 一个方向都没有时和 targets.recommend 一样回 no_target，否则让模型省略编号
	if err != nil && args.TargetID != 0 {
		if current, currentErr := a.deps.Ability.List(ctx, 0); currentErr == nil && current.State == "no_target" {
			return dataOutput(abilityToolResult{State: "no_target", Items: []abilityToolItem{}})
		} else if currentErr == nil {
			return toolOutput{}, &invalidToolArguments{fmt.Errorf("没有编号为 %d 的求职方向；省略 target_id 即读取当前方向", args.TargetID)}
		}
	}
	if err != nil {
		return toolOutput{}, err
	}
	out := abilityToolResult{State: list.State, TargetID: list.TargetID, Items: []abilityToolItem{}}
	if list.State == "no_target" {
		return dataOutput(out)
	}
	items, hasMore := abilityToolPage(list.Groups, args)
	if args.SkillID != 0 && len(items) == 0 {
		return toolOutput{}, errors.New("所选求职方向中没有该能力项")
	}
	out.HasMore = hasMore
	if len(items) == 0 {
		return dataOutput(out)
	}
	clean, err := a.readToolTextCleaner(ctx)
	if err != nil {
		return toolOutput{}, err
	}
	for _, item := range items {
		detail, err := a.deps.Ability.Detail(ctx, list.TargetID, item.skillID)
		if errors.Is(err, sql.ErrNoRows) {
			return toolOutput{}, errors.New("所选求职方向中没有该能力项")
		}
		if err != nil {
			return toolOutput{}, err
		}
		out.Items = append(out.Items, projectAbilityItem(item.group, detail, clean))
	}
	return dataOutput(out)
}

type groupedToolSkill struct {
	skillID int64
	group   string
}

func abilityToolPage(groups []ability.Group, args abilityToolArgs) ([]groupedToolSkill, bool) {
	if args.SkillID != 0 {
		for _, group := range groups {
			for _, item := range group.Items {
				if item.SkillID == args.SkillID {
					return []groupedToolSkill{{item.SkillID, group.Key}}, false
				}
			}
		}
		return nil, false
	}
	limit, offset := int64(12), int64(0)
	if args.Limit != nil {
		limit = *args.Limit
	}
	if args.Offset != nil {
		offset = *args.Offset
	}
	page := make([]groupedToolSkill, 0, limit)
	for _, group := range groups {
		if args.Group != "" && group.Key != args.Group {
			continue
		}
		for _, item := range group.Items {
			if offset > 0 {
				offset--
				continue
			}
			if int64(len(page)) == limit {
				return page, true
			}
			page = append(page, groupedToolSkill{item.SkillID, group.Key})
		}
	}
	return page, false
}

func projectAbilityItem(group string, detail ability.DetailResult, clean func(string) string) abilityToolItem {
	item := detail.Item
	out := abilityToolItem{
		SkillID: item.SkillID, Name: clean(item.Name), Group: group, Grade: item.Grade,
		AssessmentState: item.AssessmentState, Mentions: item.Mentions,
		CurrentCriterion: clean(detail.CurrentCriterion), NextCriterion: clean(detail.NextCriterion),
		Refs: []abilityToolRef{}, Suggestions: []abilityToolSuggestion{},
	}
	// 仅携带当前档仍可核对的编号，避免暴露原文定位和历史记录。
	for _, ref := range detail.CurrentRefs {
		key := abilityToolRef{Kind: ref.Kind, ID: ref.ID, SubIndex: ref.SubIndex}
		if ref.CanOpen && !slices.Contains(out.Refs, key) {
			out.Refs = append(out.Refs, key)
		}
	}
	for _, suggestion := range detail.Suggestions {
		out.Suggestions = append(out.Suggestions, abilityToolSuggestion{
			Kind: suggestion.Kind, Title: clean(suggestion.Title), Grade: suggestion.Grade,
			Criterion: clean(suggestion.Criterion), Deliverable: clean(suggestion.Deliverable),
			Verification: clean(suggestion.Verification),
		})
	}
	return out
}

type recommendationToolItem struct {
	Name         string          `json:"name"`
	JobType      profile.JobType `json:"job_type"`
	SharedSkills []string        `json:"shared_skills"`
	Reasons      []string        `json:"reasons"`
}

func targetsRecommend(ctx context.Context, a *Agent, call invocation) (toolOutput, error) {
	var args struct {
		TargetID int64 `json:"target_id"`
	}
	if err := json.Unmarshal(call.Args, &args); err != nil {
		return toolOutput{}, &invalidToolArguments{err}
	}
	result, err := a.deps.Recommendations.Read(ctx, args.TargetID)
	if err != nil {
		return toolOutput{}, err
	}
	out := struct {
		State string                   `json:"state"`
		Items []recommendationToolItem `json:"items"`
	}{result.State, make([]recommendationToolItem, 0, len(result.Items))}
	if len(result.Items) == 0 {
		return dataOutput(out)
	}
	clean, err := a.readToolTextCleaner(ctx)
	if err != nil {
		return toolOutput{}, err
	}
	for _, item := range result.Items {
		projected := recommendationToolItem{
			Name: clean(item.Name), JobType: item.JobType,
			SharedSkills: make([]string, 0, len(item.SharedSkills)), Reasons: make([]string, 0, len(item.Reasons)),
		}
		for _, skill := range item.SharedSkills {
			projected.SharedSkills = append(projected.SharedSkills, clean(skill))
		}
		for _, reason := range item.Reasons {
			for _, ref := range item.Refs {
				if ref.Kind == "claim" && ref.Label != "" {
					reason = strings.ReplaceAll(reason, "已确认要点 "+ref.Label+" 涉及", "已确认的经历要点涉及")
				}
			}
			projected.Reasons = append(projected.Reasons, clean(reason))
		}
		out.Items = append(out.Items, projected)
	}
	return dataOutput(out)
}

var toolSourcePath = regexp.MustCompile(`(?i)(?:[a-z][a-z0-9+.-]*://|(?:ssh|git)@[^\s:]+:|(?:[a-z]:)?[\\/]|[a-z0-9_.~+#-]+[\\/])[^\s，。；、！？）<>"'\x60⟦⟧]+`)
var toolSourceFile = regexp.MustCompile(`(?i)[\pL\pN_.-]+\.(?:c|cc|cpp|cs|go|h|java|js|json|jsx|kt|md|pdf|py|rb|rs|sh|sql|swift|toml|ts|tsx|txt|yaml|yml|zip|docx|xlsx)\b`)

func (a *Agent) readToolTextCleaner(ctx context.Context) (func(string) string, error) {
	mask := redact.MaskForLog
	if a.deps.Registry != nil {
		var err error
		mask, err = redact.NewLogMasker(ctx, a.deps.Registry, redact.Options{})
		if err != nil {
			return nil, err
		}
	}
	return func(text string) string {
		text = toolSourcePath.ReplaceAllStringFunc(mask(text), func(path string) string {
			switch strings.ToLower(path) {
			case "a/b", "ci/cd", "http/1.1", "http/2", "http/3", "i/o", "tcp/ip":
				return path
			}
			return "[已省略]"
		})
		return toolSourceFile.ReplaceAllString(text, "[已省略]")
	}, nil
}
