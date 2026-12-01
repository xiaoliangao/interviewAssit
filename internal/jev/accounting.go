package jev

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math/big"

	"cv/internal/store/sqlitegen"
)

func (c *Client) exchangeRate(ctx context.Context) (*big.Rat, error) {
	raw, err := c.config.DB.GetSetting(ctx, "fx.rates")
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	var rates map[string]json.Number
	if len(raw) != 0 && json.Unmarshal(raw, &rates) != nil {
		return nil, errors.New("汇率设置格式无效")
	}
	rate, ok := new(big.Rat).SetString(string(rates["USD"]))
	if !ok || rate.Sign() <= 0 {
		return nil, errors.New("Jev 记账需要美元兑人民币汇率")
	}
	return rate, nil
}

func roundedMicro(amount *big.Rat) (int64, error) {
	rounded := new(big.Rat).Add(amount, big.NewRat(1, 2))
	units := new(big.Int).Quo(rounded.Num(), rounded.Denom())
	if !units.IsInt64() {
		return 0, errors.New("Jev 用量超出可记账范围")
	}
	return units.Int64(), nil
}

func (c *Client) bill(ctx context.Context, req Request, model string, usage Usage, rate *big.Rat) (int64, error) {
	dollars := new(big.Rat).Mul(big.NewRat(usage.InputTokens, 1), big.NewRat(42, 1000))
	usd, err := roundedMicro(dollars)
	if err != nil {
		return 0, err
	}
	cny, err := roundedMicro(new(big.Rat).Mul(dollars, rate))
	if err != nil {
		return 0, err
	}
	var taskID sql.NullInt64
	if req.TaskID != nil {
		taskID = sql.NullInt64{Int64: *req.TaskID, Valid: true}
	}
	_, err = c.config.DB.InsertUsage(ctx, sqlitegen.InsertUsageParams{
		Kind: "llm", Task: req.Task, Provider: "typesafe", Model: sql.NullString{String: model, Valid: true},
		InputTokens: sql.NullInt64{Int64: usage.InputTokens, Valid: true}, OutputTokens: sql.NullInt64{Int64: usage.OutputTokens, Valid: true},
		Currency: "USD", CostMicro: sql.NullInt64{Int64: usd, Valid: true}, CostMicroCny: sql.NullInt64{Int64: cny, Valid: true},
		TaskID: taskID, TraceID: req.TraceID, CreatedAt: c.config.Now().UnixMilli(),
	})
	return cny, err
}
