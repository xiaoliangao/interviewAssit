package agent

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"cv/internal/agent/agentapi"
	"cv/internal/applications"
	"cv/internal/apply"
	"cv/internal/llm"
	"cv/internal/store/sqlitegen"
)

type ApplicationTools interface {
	Add(context.Context, applications.AddInput) (applications.AddResult, error)
	Get(context.Context, int64) (apply.Application, error)
	ProposeProgress(context.Context, applications.ProgressInput, int64, string) (int64, error)
	EnqueueTailor(context.Context, int64, int64, string, string) (int64, error)
	ProposeApplyStart(context.Context, apply.ApplyParams, int64, string) (int64, error)
}

type GreetingRequest struct {
	ApplicationID int64
	JobID         int64
	TargetID      int64
}

func applicationToolsAvailable(deps Deps) bool { return deps.Applications != nil }

func addApplicationTool(str, id map[string]any) tool {
	return tool{
		definition: definition(agentapi.ApplicationsAdd, "把用户明确要添加的岗位链接或 JD 记到投递草稿。仅在用户要求时生成定制简历。遇到同名岗位，先让用户选择更新或新建。", map[string]any{
			"url": str, "jd": str, "company": str, "title": str, "city": str, "target_id": id,
			"channel": str, "tailor": map[string]any{"type": "boolean"},
			"duplicate": map[string]any{"type": "string", "enum": []any{"update", "new"}}, "job_id": id,
		}, nil),
		available: applicationToolsAvailable, rerun: true, keepPlaceholders: true,
		run: func(ctx context.Context, a *Agent, input invocation) (toolOutput, error) {
			var args struct {
				applications.AddInput
				Tailor bool `json:"tailor"`
			}
			if err := json.Unmarshal(input.Args, &args); err != nil {
				return toolOutput{}, err
			}
			if input.ConversationID > 0 {
				session, err := a.deps.Caller.Session(ctx, scope(input.ConversationID))
				if err != nil {
					return toolOutput{}, err
				}
				// 来自助手的链接直接交给网页层；只为本机存储恢复 JD 和描述字段。
				for _, field := range []*string{&args.JD, &args.Company, &args.Title, &args.City, &args.Channel} {
					*field, err = session.Restore(*field)
					if err != nil {
						return toolOutput{}, errors.New("无法还原岗位资料，请重新提供")
					}
				}
			}
			if input.UserItemID > 0 && args.JD == "" && args.URL == "" {
				_, pasted, err := a.applicationUserInput(ctx, input)
				if err != nil {
					return toolOutput{}, err
				}
				if len(pasted) == 1 {
					args.JD = pasted[0]
				}
			}
			args.Status, args.DeferResume, args.RequestKey = apply.StatusDraft, !args.Tailor, input.CallKey
			args.ModelContext = applications.ModelContext{
				ConversationID: input.ConversationID, TaskID: input.TaskID,
				TraceID: input.TraceID, Background: input.Background,
			}
			result, err := a.deps.Applications.Add(ctx, args.AddInput)
			if err != nil {
				return toolOutput{}, errors.New("添加投递失败，请核对链接、JD 和求职方向")
			}
			type candidateID struct {
				JobID         int64  `json:"job_id"`
				ApplicationID *int64 `json:"application_id"`
			}
			data := struct {
				Kind          string        `json:"kind"`
				ApplicationID int64         `json:"application_id,omitempty"`
				JobID         int64         `json:"job_id,omitempty"`
				Status        apply.Status  `json:"status,omitempty"`
				Candidates    []candidateID `json:"candidates,omitempty"`
				TaskID        int64         `json:"task_id,omitempty"`
			}{Kind: result.Kind, TaskID: result.TaskID}
			if app := result.Application; app != nil {
				data.ApplicationID, data.JobID, data.Status = app.ID, app.JobID, app.Status
			}
			for _, match := range result.Candidates {
				data.Candidates = append(data.Candidates, candidateID{JobID: match.JobID, ApplicationID: match.ApplicationID})
			}
			return dataOutput(data)
		},
	}
}

func applicationProgressTool(str, id map[string]any) tool {
	return tool{
		definition: definition("applications.progress", "根据用户报告或转述的消息，提出投递进度确认卡片。可附面试安排和是否希望生成备面简报。", map[string]any{
			"application_id": id,
			"status": map[string]any{"type": "string", "enum": []any{
				"draft", "greeted", "applied", "assessment", "interviewing", "intent",
				"offer", "accepted", "declined", "rejected", "closed",
			}},
			"interview": map[string]any{"type": "object", "additionalProperties": false,
				"properties": map[string]any{"at": id, "round": str, "place": str, "note": str}},
			"brief": map[string]any{"type": "boolean"},
		}, []string{"application_id"}),
		available: applicationToolsAvailable, modelOnly: true, end: true,
		run: func(ctx context.Context, a *Agent, input invocation) (toolOutput, error) {
			var args applications.ProgressInput
			if err := json.Unmarshal(input.Args, &args); err != nil {
				return toolOutput{}, err
			}
			quote, err := a.progressQuote(ctx, input)
			if err != nil {
				return toolOutput{}, err
			}
			args.Quote = quote
			proposalID, err := a.deps.Applications.ProposeProgress(ctx, args, input.ConversationID, input.CallKey)
			if err != nil {
				return toolOutput{}, errors.New("无法提出进度卡片，请核对投递编号和进度")
			}
			return applicationCardOutput(proposalID)
		},
	}
}

func (a *Agent) progressQuote(ctx context.Context, input invocation) (string, error) {
	match, pasted, err := a.applicationUserInput(ctx, input)
	if err != nil {
		return "", err
	}
	m := metadata(match)
	if match.ID == 0 || m.Withdrawn {
		return "", errors.New("请在对话中提供要记录的进度原话")
	}
	var texts []string
	if m.NoUserText == nil || !*m.NoUserText {
		session, err := a.deps.Caller.Session(ctx, scope(input.ConversationID))
		if err != nil {
			return "", err
		}
		raw := viewItem(match, session).Content
		var msg llm.Message
		if json.Unmarshal(raw, &msg) != nil || msg.Role != llm.RoleUser {
			var quote string
			if json.Unmarshal(raw, &quote) == nil && strings.TrimSpace(quote) != "" {
				texts = append(texts, quote)
			}
		} else {
			parts := msg.Parts
			if len(parts) > 1 && strings.HasPrefix(parts[0].Text, "[当前对话附注]") {
				parts = parts[1:]
			}
			for _, part := range parts {
				if part.Text != "" {
					texts = append(texts, part.Text)
				}
			}
		}
	}
	texts = append(texts, pasted...)
	if quote := strings.Join(texts, "\n"); strings.TrimSpace(quote) != "" {
		return quote, nil
	}
	return "", errors.New("无法读取进度原话")
}

func (a *Agent) applicationUserInput(ctx context.Context, input invocation) (sqlitegen.ConversationItem, []string, error) {
	var user sqlitegen.ConversationItem
	var pasted []string
	err := a.read(ctx, func(q *sqlitegen.Queries) error {
		conversation, err := q.AgentConversation(ctx, input.ConversationID)
		if err != nil {
			return err
		}
		rows, err := q.AgentItems(ctx, input.ConversationID)
		if err != nil {
			return err
		}
		branch := conversationBranch(rows, conversation.LeafID.Int64)
		for i, row := range branch {
			if row.ID == input.UserItemID && row.Kind == "user" {
				user = row
				if metadata(user).Withdrawn {
					break
				}
				for _, attached := range branch[i+1:] {
					if attached.Kind != "external" {
						break
					}
					var details struct {
						Raw string `json:"raw"`
					}
					if json.Unmarshal([]byte(attached.Details.String), &details) == nil && strings.TrimSpace(details.Raw) != "" {
						pasted = append(pasted, details.Raw)
					}
				}
				break
			}
		}
		return nil
	})
	return user, pasted, err
}

func tailorResumeTool(id map[string]any) tool {
	return tool{
		definition: definition(agentapi.ResumeTailor, "为岗位加入定制简历任务。未指定方向时使用当前方向。", map[string]any{
			"job_id": id, "target_id": id,
		}, []string{"job_id"}),
		available: applicationToolsAvailable, rerun: true,
		run: func(ctx context.Context, a *Agent, input invocation) (toolOutput, error) {
			var args applications.TailorInput
			if err := json.Unmarshal(input.Args, &args); err != nil {
				return toolOutput{}, err
			}
			targetID, err := a.applicationTarget(ctx, args.TargetID)
			if err != nil {
				return toolOutput{}, err
			}
			taskID, err := a.deps.Applications.EnqueueTailor(ctx, args.JobID, targetID, input.CallKey, input.TraceID)
			if err != nil {
				return toolOutput{}, errors.New("无法加入定制简历任务，请核对岗位和求职方向")
			}
			return dataOutput(map[string]int64{"task_id": taskID})
		},
	}
}

func startApplyTool(str, id map[string]any) tool {
	return tool{
		definition: definition(agentapi.ApplyStart, "提出准备网申的确认卡片，用户同意后才加入网申任务。", map[string]any{
			"application_id": id, "start_url": str,
		}, []string{"application_id"}),
		available: applicationToolsAvailable, end: true, keepPlaceholders: true,
		run: func(ctx context.Context, a *Agent, input invocation) (toolOutput, error) {
			var args apply.ApplyParams
			if err := json.Unmarshal(input.Args, &args); err != nil {
				return toolOutput{}, err
			}
			proposalID, err := a.deps.Applications.ProposeApplyStart(ctx, args, input.ConversationID, input.CallKey)
			if err != nil {
				return toolOutput{}, errors.New("无法提出网申确认卡片，请核对投递编号")
			}
			return applicationCardOutput(proposalID)
		},
	}
}

func applicationCardOutput(id int64) (toolOutput, error) {
	output, err := dataOutput(struct {
		ProposalID int64  `json:"proposal_id"`
		Status     string `json:"status"`
	}{id, "pending"})
	output.ProposalID = id
	return output, err
}

func greetOutreachTool(id map[string]any) tool {
	return tool{
		definition: definition(agentapi.OutreachGreet, "为 BOSS 岗位排一个招呼语草稿任务。提供投递编号或岗位编号。", map[string]any{
			"application_id": id, "job_id": id, "target_id": id,
		}, nil),
		available: func(deps Deps) bool {
			return deps.EnqueueGreetingDraft != nil && deps.Applications != nil
		},
		rerun: true,
		run: func(ctx context.Context, a *Agent, input invocation) (toolOutput, error) {
			var args struct {
				ApplicationID int64 `json:"application_id"`
				JobID         int64 `json:"job_id"`
				TargetID      int64 `json:"target_id"`
			}
			if err := json.Unmarshal(input.Args, &args); err != nil {
				return toolOutput{}, err
			}
			if args.ApplicationID > 0 {
				app, err := a.deps.Applications.Get(ctx, args.ApplicationID)
				if err != nil || (args.JobID != 0 && args.JobID != app.JobID) ||
					(args.TargetID != 0 && args.TargetID != app.TargetID) {
					return toolOutput{}, errors.New("请核对 BOSS 投递编号")
				}
				args.JobID, args.TargetID = app.JobID, app.TargetID
			}
			if args.JobID <= 0 {
				return toolOutput{}, errors.New("请提供 BOSS 岗位编号")
			}
			targetID, err := a.applicationTarget(ctx, args.TargetID)
			if err != nil {
				return toolOutput{}, err
			}
			taskID, err := a.deps.EnqueueGreetingDraft(ctx, GreetingRequest{
				ApplicationID: args.ApplicationID, JobID: args.JobID, TargetID: targetID,
			}, input.CallKey)
			if err != nil {
				return toolOutput{}, errors.New("无法加入 BOSS 招呼语草稿任务")
			}
			return dataOutput(map[string]int64{"task_id": taskID})
		},
	}
}

func (a *Agent) applicationTarget(ctx context.Context, targetID int64) (int64, error) {
	if targetID > 0 {
		return targetID, nil
	}
	if a.deps.CurrentTarget != nil {
		id, err := a.deps.CurrentTarget(ctx)
		if err == nil && id > 0 {
			return id, nil
		}
	}
	return 0, errors.New("请先选择求职方向")
}
