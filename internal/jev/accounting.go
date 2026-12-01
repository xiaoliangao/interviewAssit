package jev

import (
	"context"
	"database/sql"
	"errors"
	"math/big"

	"cv/internal/store/sqlitegen"
)

func roundedMicro(amount *big.Rat) (int64, error) {
	rounded := new(big.Rat).Add(amount, big.NewRat(1, 2))
	units := new(big.Int).Quo(rounded.Num(), rounded.Denom())
	if !units.IsInt64() {
		return 0, errors.New("Jev 用量超出可记账范围")
	}
	return units.Int64(), nil
}

// bill 按美元记一行用量：Jev 按美元计价，不折算人民币（11-30 定：美元就记美元），
// 所以 cost_micro_cny 留空，不计入人民币的月度上限；花费页把美元单列。
func (c *Client) bill(ctx context.Context, req Request, model string, usage Usage) error {
	// 每百万输入 token 0.042 美元，即每 token 0.042 微美元；输出不收费
	usd, err := roundedMicro(new(big.Rat).Mul(big.NewRat(usage.InputTokens, 1), big.NewRat(42, 1000)))
	if err != nil {
		return err
	}
	var taskID sql.NullInt64
	if req.TaskID != nil {
		taskID = sql.NullInt64{Int64: *req.TaskID, Valid: true}
	}
	_, err = c.config.DB.InsertUsage(ctx, sqlitegen.InsertUsageParams{
		Kind: "llm", Task: req.Task, Provider: "typesafe", Model: sql.NullString{String: model, Valid: true},
		InputTokens: sql.NullInt64{Int64: usage.InputTokens, Valid: true}, OutputTokens: sql.NullInt64{Int64: usage.OutputTokens, Valid: true},
		Currency: "USD", CostMicro: sql.NullInt64{Int64: usd, Valid: true},
		TaskID: taskID, TraceID: req.TraceID, CreatedAt: c.config.Now().UnixMilli(),
	})
	return err
}
