package interview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"

	"cv/internal/llm"
)

func (s *Service) EstimateMicroCNY(ctx context.Context, id int64) (int64, error) {
	row, err := s.row(ctx, id)
	if err != nil {
		return 0, err
	}
	state, err := mock(row)
	if err != nil {
		return 0, err
	}
	var routing llm.Routing
	var prices map[string]llm.Price
	var fx map[string]float64
	for _, setting := range []struct {
		key    string
		target any
	}{
		{"models.routing", &routing}, {"models.prices", &prices}, {"fx.rates", &fx},
	} {
		raw, err := s.deps.DB.GetSetting(ctx, setting.key)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return 0, err
		}
		if err := json.Unmarshal(raw, setting.target); err != nil {
			return 0, fmt.Errorf("无法读取模型计价设置 %s", setting.key)
		}
	}
	// 约每两分钟一答，分别估面试官、每答评证和结束复盘的输入与输出。
	turns := max(1, float64(state.Options.MaxMinutes)/2)
	estimates := []struct {
		task          llm.Task
		input, output float64
	}{
		{llm.TaskInterviewer, (2200 + 100*turns) * turns, 120 * turns},
		{llm.TaskDebrief, 900*turns + 1200 + 220*turns, 140*turns + 700},
	}
	if state.Options.Mode == "voice" {
		turns = math.Ceil(turns)
		estimates[0].task = llm.TaskExaminer
		estimates[0].input = examinerInputTokens * turns
		estimates[0].output = examinerOutputTokens * turns
		estimates = estimates[:1]
	}
	var total float64
	for _, estimate := range estimates {
		model, _, err := routing.Resolve(estimate.task)
		if err != nil {
			return 0, err
		}
		price := prices[modelName(model)]
		rate := fx[price.Currency]
		if price.Currency == "CNY" {
			rate = 1
		}
		if rate <= 0 || price.InputMicroPerMillion < 0 || price.OutputMicroPerMillion < 0 {
			return 0, fmt.Errorf("模型 %s 没有可用的人民币单价", modelName(model))
		}
		total += rate * (estimate.input*float64(price.InputMicroPerMillion) + estimate.output*float64(price.OutputMicroPerMillion)) / 1_000_000
	}
	if total >= float64(math.MaxInt64) {
		return 0, errors.New("模型预计花费超出可计算范围")
	}
	return int64(math.Ceil(total)), nil
}
