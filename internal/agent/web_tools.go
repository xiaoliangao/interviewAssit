package agent

import (
	"context"
	"encoding/json"
	"errors"

	"cv/internal/agent/agentapi"
	"cv/internal/jobs"
	"cv/internal/tasks"
	"cv/internal/web"
)

type WebTools interface {
	Search(context.Context, string, web.SearchOptions) (web.Results, error)
	Ask(context.Context, web.AskInput) (web.Answer, error)
	ImportJobs(context.Context, web.ImportInput) (web.ImportResult, error)
}

func webAvailable(deps Deps) bool { return deps.Web != nil }

func webSearchTool(str, limit map[string]any) tool {
	return tool{
		definition: definition(agentapi.WebSearch, "联网搜索公开资料。返回搜索服务、标题、链接和摘要。", map[string]any{
			"query": str, "limit": limit, "site": str,
		}, []string{"query"}),
		parallel: true, available: webAvailable, keepPlaceholders: true,
		run: func(ctx context.Context, a *Agent, input invocation) (toolOutput, error) {
			var args struct {
				Query string `json:"query"`
				Limit int    `json:"limit"`
				Site  string `json:"site"`
			}
			if err := json.Unmarshal(input.Args, &args); err != nil {
				return toolOutput{}, err
			}
			hits, err := a.deps.Web.Search(ctx, args.Query, web.SearchOptions{
				Limit: args.Limit, Site: args.Site, ConversationID: input.ConversationID,
				TaskID: input.TaskID, TraceID: input.TraceID,
			})
			if err != nil {
				return toolOutput{}, err
			}
			return dataOutput(externalSearchResults(hits))
		},
	}
}

func webFetchTool(str map[string]any) tool {
	return tool{
		definition: definition(agentapi.WebFetch, "读取网页并回答具体问题，返回引用编号。小红书只给链接。", map[string]any{
			"url": str, "question": str,
		}, []string{"url", "question"}),
		parallel: true, available: webAvailable, keepPlaceholders: true,
		run: func(ctx context.Context, a *Agent, input invocation) (toolOutput, error) {
			var args web.AskInput
			if err := json.Unmarshal(input.Args, &args); err != nil {
				return toolOutput{}, err
			}
			args.ConversationID, args.TaskID, args.TraceID, args.Background = input.ConversationID, input.TaskID, input.TraceID, input.Background
			answer, err := a.deps.Web.Ask(ctx, args)
			if err != nil {
				return toolOutput{}, err
			}
			return dataOutput(answer)
		},
	}
}

func importJobsTool(str map[string]any) tool {
	return tool{
		definition: definition(agentapi.JobsImport, "读取挑选出的招聘官网或校招公告，解析岗位、去重入库并打分。", map[string]any{
			"urls": map[string]any{"type": "array", "minItems": 1, "maxItems": 20, "items": str}, "query": str,
		}, []string{"urls", "query"}),
		available: webAvailable, keepPlaceholders: true,
		run: func(ctx context.Context, a *Agent, input invocation) (toolOutput, error) {
			var args web.ImportInput
			if err := json.Unmarshal(input.Args, &args); err != nil {
				return toolOutput{}, err
			}
			args.ConversationID, args.TaskID, args.TraceID, args.Background = input.ConversationID, input.TaskID, input.TraceID, input.Background
			result, err := a.deps.Web.ImportJobs(ctx, args)
			if err != nil {
				return toolOutput{}, err
			}
			return dataOutput(result)
		},
	}
}

func collectJobsTool() tool {
	return tool{
		definition: definition(agentapi.JobsCollect, "立即排一次只读的后台岗位采集任务。", map[string]any{}, nil),
		rerun:      true,
		run: func(ctx context.Context, a *Agent, input invocation) (toolOutput, error) {
			params, err := json.Marshal(jobs.CollectParams{Manual: true})
			if err != nil {
				return toolOutput{}, err
			}
			task, err := a.deps.Queue.Enqueue(ctx, tasks.Spec{
				Kind: jobs.CollectTask, Params: params, IdempotencyKey: input.CallKey, TraceID: input.TraceID,
			})
			if err != nil {
				return toolOutput{}, err
			}
			return dataOutput(map[string]int64{"task_id": task.ID})
		},
	}
}

func rankScoreTool(id map[string]any) tool {
	return tool{
		definition: definition(agentapi.RankScore, "按当前求职方向为岗位打分。", map[string]any{
			"job_ids": map[string]any{"type": "array", "minItems": 1, "maxItems": 100, "uniqueItems": true, "items": id},
		}, []string{"job_ids"}),
		available: func(deps Deps) bool { return deps.JobScorer != nil && deps.CurrentTarget != nil },
		run: func(ctx context.Context, a *Agent, input invocation) (toolOutput, error) {
			var args jobs.RankParams
			if err := json.Unmarshal(input.Args, &args); err != nil {
				return toolOutput{}, err
			}
			target, err := a.deps.CurrentTarget(ctx)
			if err != nil {
				return toolOutput{}, err
			}
			if target <= 0 {
				return toolOutput{}, errors.New("请先设置当前求职方向")
			}
			if err := a.deps.JobScorer.Score(ctx, args.JobIDs, target); err != nil {
				return toolOutput{}, err
			}
			args.TargetID = target
			return dataOutput(args)
		},
	}
}
