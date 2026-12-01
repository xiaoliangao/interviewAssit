package llmcall

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/big"
	"time"

	"cv/internal/core/proposals"
	"cv/internal/llm"
	"cv/internal/store/sqlitegen"
)

type callBill struct {
	total    int64
	attempts int
	known    bool
}

func (bill *callBill) cost() *int64 {
	if !bill.known || bill.attempts == 0 {
		return nil
	}
	return &bill.total
}

func (s *Service) recordUsage(ctx context.Context, record llm.UsageRecord, rates map[string]json.Number, bill *callBill) error {
	cny := convertToCNY(record.CostMicro, record.Currency, rates)
	_, err := s.deps.DB.InsertUsage(ctx, sqlitegen.InsertUsageParams{
		Kind: record.Kind, Task: string(record.Task), Provider: record.Provider,
		Model:            sql.NullString{String: record.Model, Valid: record.Model != ""},
		InputTokens:      sql.NullInt64{Int64: record.InputTokens, Valid: record.Reported},
		OutputTokens:     sql.NullInt64{Int64: record.OutputTokens, Valid: record.Reported},
		CacheReadTokens:  sql.NullInt64{Int64: record.CacheReadTokens, Valid: record.Reported},
		CacheWriteTokens: sql.NullInt64{Int64: record.CacheWriteTokens, Valid: record.Reported},
		Currency:         record.Currency, CostMicro: nullInt(record.CostMicro), CostMicroCny: nullInt(cny),
		ConversationID: nullInt(record.ConversationID), TaskID: nullInt(record.TaskID),
		TraceID: record.TraceID, CreatedAt: s.deps.Now().UnixMilli(),
	})
	bill.attempts++
	if err != nil || cny == nil || *cny > math.MaxInt64-bill.total {
		bill.known = false
	} else {
		bill.total += *cny
	}
	return err
}

func nullInt(value *int64) sql.NullInt64 {
	if value == nil {
		return sql.NullInt64{}
	}
	return sql.NullInt64{Int64: *value, Valid: true}
}

func convertToCNY(micro *int64, currency string, rates map[string]json.Number) *int64 {
	if micro == nil || currency == "CNY" {
		return micro
	}
	rate, ok := new(big.Rat).SetString(string(rates[currency]))
	if !ok || rate.Sign() <= 0 {
		return nil
	}
	rate.Mul(rate, new(big.Rat).SetInt64(*micro))
	rate.Add(rate, big.NewRat(1, 2))
	var rounded big.Int
	rounded.Quo(rate.Num(), rate.Denom())
	if !rounded.IsInt64() {
		return nil
	}
	value := rounded.Int64()
	return &value
}

func monthStart(now time.Time) time.Time {
	return time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, now.Location())
}

func budgetCardKey(now time.Time) string { return "budget:" + now.Format("2006-01") }

func formatCNY(micro int64) string {
	const perCent = 10_000
	cents := micro/perCent + (micro%perCent+perCent/2)/perCent
	return fmt.Sprintf("%d.%02d", cents/100, cents%100)
}

func (s *Service) checkBudget(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.deps.Now()
	spent, err := s.deps.DB.MonthlyUsage(ctx, now)
	if err != nil {
		return err
	}
	limit, err := s.readBudget(ctx)
	if err != nil || spent < limit {
		return err
	}
	title := fmt.Sprintf("本月模型花费已用 ¥%s，上限 ¥%s", formatCNY(spent), formatCNY(limit))
	expires := monthStart(now).AddDate(0, 1, 0)
	payload, err := json.Marshal(map[string]string{"month": now.Format("2006-01"), "action": "models.settings"})
	if err != nil {
		return errors.Join(ErrBudgetExceeded, err)
	}
	_, err = s.deps.Proposals.Create(ctx, proposals.Draft{
		Kind: "system.budget", Title: title, Source: proposals.FromSystem,
		DedupeKey: budgetCardKey(now), Expires: &expires,
		Items: []proposals.DraftItem{{Summary: title, Payload: payload}},
	})
	return errors.Join(ErrBudgetExceeded, err)
}

// RemainingMicroCNY 是本月还能花的钱（微元，不低于 0）：月度上限减去本月 usage 合计。
// 语音模拟面试开场前用它报余额，和模型调用共用一个月度上限。
func (s *Service) RemainingMicroCNY(ctx context.Context) (int64, error) {
	spent, err := s.deps.DB.MonthlyUsage(ctx, s.deps.Now())
	if err != nil {
		return 0, err
	}
	limit, err := s.readBudget(ctx)
	if err != nil {
		return 0, err
	}
	return max(limit-spent, 0), nil
}
