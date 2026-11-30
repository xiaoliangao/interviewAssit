package llm

import (
	"context"
	"math/big"
	"time"
)

func (gateway *Gateway) recordUsage(ctx context.Context, request CallRequest, result CallResult) error {
	if gateway.Record == nil {
		return nil
	}
	record := UsageRecord{
		TokenUsage: result.Usage, Kind: "llm", Task: request.Task,
		Provider: result.Model.Provider, Model: result.Model.Model,
		Currency: "CNY", ConversationID: request.ConversationID, TaskID: request.TaskID,
		TraceID: request.TraceID, CreatedAt: time.Now(),
	}
	if price, ok := gateway.Prices[result.Model]; ok && price.Currency != "" {
		record.Currency = price.Currency
		record.CostMicro = costMicro(result.Usage, price)
	}
	// 取消推理时，已返回的用量仍要写入账本。
	return gateway.Record(context.WithoutCancel(ctx), record)
}

func costMicro(usage TokenUsage, price Price) *int64 {
	uncached := usage.InputTokens - usage.CacheReadTokens - usage.CacheWriteTokens
	if !usage.Reported || uncached < 0 {
		return nil
	}
	charges := [][2]int64{
		{uncached, price.InputMicroPerMillion}, {usage.OutputTokens, price.OutputMicroPerMillion},
		{usage.CacheReadTokens, price.ReadMicroPerMillion}, {usage.CacheWriteTokens, price.WriteMicroPerMillion},
	}
	var total big.Int
	for _, charge := range charges {
		if charge[0] < 0 || charge[1] < 0 {
			return nil
		}
		var part big.Int
		part.Mul(big.NewInt(charge[0]), big.NewInt(charge[1]))
		total.Add(&total, &part)
	}
	total.Add(&total, big.NewInt(500_000))
	total.Quo(&total, big.NewInt(1_000_000))
	if !total.IsInt64() {
		return nil
	}
	value := total.Int64()
	return &value
}
