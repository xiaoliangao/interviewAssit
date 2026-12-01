package llm

import (
	"context"
	"time"
)

func (gateway *Gateway) recordUsage(ctx context.Context, request CallRequest, result CallResult) error {
	if gateway.Record == nil {
		return nil
	}
	record := UsageRecord{
		TokenUsage: result.Usage, Kind: "llm", Task: request.Task,
		Provider: result.Model.Provider, Model: result.Model.Model,
		ConversationID: request.ConversationID, TaskID: request.TaskID,
		TraceID: request.TraceID, CreatedAt: time.Now(),
	}
	// 取消推理时，已返回的用量仍要保存。
	return gateway.Record(context.WithoutCancel(ctx), record)
}
