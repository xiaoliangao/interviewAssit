package agent

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"cv/internal/agent/agentapi"
	"cv/internal/core/llmcall"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/tasks"
)

const suggestionsPromptVersion = "assistant-suggest-v2"

//go:embed prompt/assistant-suggest-v2.md
var suggestionsPrompt string

// 只约束结构；句数、长度、编号交给 filterSuggestionQuestions 逐句筛，一句不合格只丢这一句，不让整次调用作废
var suggestionsSchema = json.RawMessage(`{
  "type":"object","additionalProperties":false,"required":["questions"],
  "properties":{"questions":{"type":"array","minItems":1,
    "items":{"type":"object","additionalProperties":false,"required":["text","capability"],
      "properties":{"text":{"type":"string","minLength":1},"capability":{"type":"integer"}}}}}
}`)

type suggestionCapability struct {
	ID    int64  `json:"id"`
	Label string `json:"label"`
}

// suggestionCapabilities 只列现状下做了有结果的事：没有资料不查经历要点，没有岗位不查岗位、不打分，
// 没有面试不查面试安排，没有待跟进的投递不列投递；按有无方向推荐新建或修改。
func (a *Agent) suggestionCapabilities(state suggestionState) []suggestionCapability {
	var capabilities []suggestionCapability
	for _, item := range []struct {
		id          int64
		tool, label string
	}{
		{1, "profile.draft", "把用户贴出的经历整理为待确认草稿"},
		{3, agentapi.ProfileClaims, "查看已有经历要点"},
		{4, agentapi.JobsSearch, "按关键词查找岗位"},
		{5, agentapi.WebSearch, "联网搜索招聘岗位"},
		{6, agentapi.AppsList, "列出投递时间和状态"},
		{7, agentapi.InterviewsList, "查看面试安排"},
		{8, agentapi.UsageSummary, "查看本月模型用量"},
		{9, agentapi.TasksList, "查看后台任务状态"},
		{10, agentapi.ProposeChange, "提出修改现有求职目标的确认卡片"},
		{11, agentapi.JobsCollect, "按当前方向采集岗位"},
		{12, agentapi.RankScore, "按当前求职方向为岗位打分"},
		{13, agentapi.ProposeChange, "提出新建求职方向的确认卡片"},
	} {
		switch item.id {
		case 10, 11:
			if !state.HasTarget {
				continue
			}
		case 12:
			if !state.HasTarget || state.Jobs == 0 {
				continue
			}
		case 13:
			if state.HasTarget {
				continue
			}
		case 3:
			if state.Claims == 0 {
				continue
			}
		case 4:
			if state.Jobs == 0 {
				continue
			}
		case 7:
			if state.Interviews == 0 {
				continue
			}
		case 6:
			if state.Unanswered == 0 {
				continue
			}
		}
		if a.tool(item.tool) != nil {
			capabilities = append(capabilities, suggestionCapability{ID: item.id, Label: item.label})
		}
	}
	return capabilities
}

func (a *Agent) generateSuggestions(ctx context.Context, task tasks.Task, state suggestionState, versions []int64) []string {
	taskScope := redact.Scope{Kind: redact.ScopeTask, ID: task.ID}
	var aboutYou string
	if a.deps.Memory != nil && len(versions) > 0 {
		var err error
		aboutYou, err = a.deps.Memory.Render(ctx, versions)
		if err != nil {
			return nil
		}
		session, err := a.deps.Caller.Session(ctx, taskScope)
		if err != nil {
			return nil
		}
		aboutYou, err = session.Mask(ctx, aboutYou)
		if err != nil {
			return nil
		}
		aboutYou = titleIdentity.ReplaceAllString(aboutYou, "[已省略]")
	}
	capabilities := a.suggestionCapabilities(state)
	input, err := json.Marshal(struct {
		State        suggestionState        `json:"state"`
		Capabilities []suggestionCapability `json:"capabilities"`
	}{state, capabilities})
	if err != nil {
		return nil
	}
	result, err := a.deps.Caller.Call(ctx, llmcall.Request{
		Scope: taskScope, Background: true,
		Call: llm.CallRequest{
			Task: llm.TaskAssistantSuggest, PromptVersion: suggestionsPromptVersion, SystemPrompt: suggestionsPrompt,
			AboutYou: aboutYou, OutputSchema: suggestionsSchema,
			Messages: []llm.Message{textMessage(llm.RoleUser, string(input))},
			TaskID:   &task.ID, TraceID: task.TraceID, MaxTokens: 400, NoRetry: true,
		},
	})
	// 模型可能编出身份占位符。逐句处理原始结果，其余有效问题仍可使用。
	if err != nil && !(len(result.JSON) > 0 && errors.Is(err, redact.ErrUnknownPlaceholder)) {
		// 只记错误，不记模型输入输出
		slog.Warn("推荐问题生成失败", "task", task.ID, "error", err)
		return nil
	}
	session, err := a.deps.Caller.Session(ctx, taskScope)
	if err != nil {
		return nil
	}
	raw := llm.ProviderResponse{Message: result.Masked}.Text()
	return filterSuggestionQuestions(ctx, session, raw, capabilities)
}

func filterSuggestionQuestions(ctx context.Context, session *redact.Session, raw string, capabilities []suggestionCapability) []string {
	var output struct {
		Questions []struct {
			Text       string      `json:"text"`
			Capability json.Number `json:"capability"`
		} `json:"questions"`
	}
	if json.Unmarshal([]byte(raw), &output) != nil {
		return nil
	}
	available := make(map[int64]bool, len(capabilities))
	for _, capability := range capabilities {
		available[capability.ID] = true
	}
	questions := make([]string, 0, len(output.Questions))
	for _, item := range output.Questions {
		id, err := item.Capability.Int64()
		if err != nil || !available[id] {
			continue
		}
		question := item.Text
		if titleIdentity.MatchString(question) || redact.MaskForLog(question) != question {
			continue
		}
		masked, err := session.Mask(ctx, question)
		if err != nil || titleIdentity.MatchString(masked) {
			continue
		}
		question, err = session.Restore(masked)
		// 句末的「？」「。」去掉，不为这个丢整句
		question = strings.TrimRightFunc(strings.TrimSpace(question), unicode.IsPunct)
		if err != nil || question == "" || utf8.RuneCountInString(question) > 24 ||
			strings.ContainsAny(question, "\r\n\"'“”‘’「」『』") || slices.Contains(questions, question) {
			continue
		}
		questions = append(questions, question)
		delete(available, id)
		if len(questions) == 5 {
			break
		}
	}
	if len(questions) < 3 {
		return nil
	}
	return questions
}
