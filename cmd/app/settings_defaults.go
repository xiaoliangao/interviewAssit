package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"cv/internal/store"
	"cv/internal/voice"
)

// realtimePrice 是百炼北京 qwen3.8-omni-flash-realtime 的单价（元 / 百万 token，2026-11-30 核对
// https://help.aliyun.com/zh/model-studio/model-pricing），单位换成微元。设置里已有就不动（你改过的价保留）。
var realtimePrice = voice.RealtimePrice{
	Currency:                   "CNY",
	InputMicroPerMillion:       1_500_000,
	OutputMicroPerMillion:      4_500_000,
	InputAudioMicroPerMillion:  6_000_000,
	OutputAudioMicroPerMillion: 12_000_000,
}

// ensureRealtimePrice 把快嘴默认模型的单价并进 models.prices（键是模型名，不带服务商；
// 文字模型的键是「服务商/模型」，两种互不影响）。没有单价时开场报价会显示「单价未知」。
func ensureRealtimePrice(ctx context.Context, db *store.DB) error {
	prices := map[string]json.RawMessage{}
	raw, err := db.GetSetting(ctx, "models.prices")
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if err == nil && json.Unmarshal(raw, &prices) != nil {
		return errors.New("models.prices 不是对象")
	}
	if prices == nil {
		prices = map[string]json.RawMessage{}
	}
	if _, ok := prices[voice.DefaultRealtimeModel]; ok {
		return nil
	}
	price, err := json.Marshal(realtimePrice)
	if err != nil {
		return err
	}
	prices[voice.DefaultRealtimeModel] = price
	merged, err := json.Marshal(prices)
	if err != nil {
		return err
	}
	return db.PutSetting(ctx, "models.prices", merged)
}

// ensureUSDRate 在 fx.rates 没有美元汇率时写一个默认值（7.2，2026-11-30 前后的大致水平）。
// Jev 按美元计价，没有汇率就算不出花费、不能计入月度上限，只能全部交回大模型（ADJ-04）。已有的值不动。
func ensureUSDRate(ctx context.Context, db *store.DB) error {
	rates := map[string]json.RawMessage{}
	raw, err := db.GetSetting(ctx, "fx.rates")
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if err == nil && json.Unmarshal(raw, &rates) != nil {
		return errors.New("fx.rates 不是对象")
	}
	if rates == nil {
		rates = map[string]json.RawMessage{}
	}
	if _, ok := rates["USD"]; ok {
		return nil
	}
	rates["USD"] = json.RawMessage("7.2")
	merged, err := json.Marshal(rates)
	if err != nil {
		return err
	}
	return db.PutSetting(ctx, "fx.rates", merged)
}
