package agent

import (
	"context"
	"encoding/json"
	"errors"

	"cv/internal/ipc"
)

// IPCMethods 将同一张工具表暴露给本机命令行。
func (a *Agent) IPCMethods() map[string]ipc.Handler {
	methods := map[string]ipc.Handler{
		"agent.show": func(ctx context.Context, raw json.RawMessage) (any, error) {
			var request struct {
				ID int64 `json:"id"`
			}
			if json.Unmarshal(raw, &request) != nil || request.ID <= 0 {
				return nil, ipc.ErrInvalidParams
			}
			return a.Show(ctx, request.ID)
		},
	}
	for _, entry := range a.tools {
		if entry.modelOnly || !a.toolAvailable(entry) {
			continue
		}
		name := entry.definition.Name
		methods[name] = func(ctx context.Context, raw json.RawMessage) (any, error) {
			var request ToolRequest
			if json.Unmarshal(raw, &request) != nil || request.ConversationID < 0 {
				return nil, ipc.ErrInvalidParams
			}
			result, err := a.RunTool(ctx, name, request)
			if err != nil {
				var invalid *invalidToolArguments
				if errors.As(err, &invalid) {
					return nil, ipc.ErrInvalidParams
				}
			}
			return result, err
		}
	}
	for name, handler := range methods {
		if name == "usage.summary" || name == "tasks.list" {
			continue
		}
		methods[name] = func(ctx context.Context, raw json.RawMessage) (any, error) {
			if err := a.checkShield(ctx); err != nil {
				return nil, err
			}
			return handler(ctx, raw)
		}
	}
	return methods
}
