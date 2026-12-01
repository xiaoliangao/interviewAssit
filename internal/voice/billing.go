package voice

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"strconv"
	"time"
	"unicode/utf8"

	"cv/internal/followup"
	"cv/internal/store/sqlitegen"
)

// RealtimePrice 沿用 models.prices 的文本单价字段，扩展两个音频单价字段。单位为微元 / 百万 token。
type RealtimePrice struct {
	Currency                   string
	InputMicroPerMillion       int64
	OutputMicroPerMillion      int64
	InputAudioMicroPerMillion  int64
	OutputAudioMicroPerMillion int64
}

type realtimeSettings struct {
	model, voice string
	silenceMS    int
	examine      time.Duration
	price        *RealtimePrice
}

func (s *Service) settings(ctx context.Context) (realtimeSettings, error) {
	model, voice := s.config.RealtimeModel, s.config.RealtimeVoice
	silence, timeout := s.config.SilenceMS, s.config.ExamineTimeoutMS
	var prices map[string]RealtimePrice
	if s.deps.Settings != nil {
		for _, setting := range []struct {
			key string
			dst any
		}{
			{"voice.realtime_model", &model},
			{"voice.realtime_voice", &voice},
			{"voice.vad_silence_ms", &silence},
			{"voice.examine_timeout_ms", &timeout},
			{"models.prices", &prices},
		} {
			raw, err := s.deps.Settings.GetSetting(ctx, setting.key)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil || json.Unmarshal(raw, setting.dst) != nil {
				return realtimeSettings{}, errors.New("无法读取实时语音设置")
			}
		}
	}
	if model == "" {
		model = DefaultRealtimeModel
	}
	if voice == "" {
		voice = DefaultRealtimeVoice
	}
	if silence == 0 {
		silence = 3000
	}
	if timeout == 0 {
		timeout = 8000
	}
	if len(model) > 128 || len(voice) > 128 || silence < 200 || silence > 6000 ||
		timeout < 1 || timeout > 60000 {
		return realtimeSettings{}, errors.New("实时语音设置超出范围")
	}
	out := realtimeSettings{model: model, voice: voice, silenceMS: silence, examine: time.Duration(timeout) * time.Millisecond}
	price, ok := prices[model]
	if !ok {
		price, ok = prices["bailian/"+model]
	}
	if ok && price.Currency == "CNY" && price.InputAudioMicroPerMillion > 0 && price.OutputAudioMicroPerMillion > 0 &&
		price.InputMicroPerMillion >= 0 && price.OutputMicroPerMillion >= 0 {
		out.price = &price
	}
	return out, nil
}

// 百炼未公布音频每秒 token 数，开场估算暂按 25。每次回复会重新计入可见历史。
const estimatedAudioTokensPerSecond = 25

func estimateCost(settings realtimeSettings, brief followup.Brief, minutes int, id, slow int64) Estimate {
	out := Estimate{InterviewID: id, RealtimeModel: settings.model, RealtimePriceKnown: settings.price != nil, ModelMicroCNY: slow}
	out.TotalMicroCNY = slow
	if settings.price == nil {
		return out
	}
	baseText := int64(650 + utf8.RuneCountInString(brief.Resume+brief.Role))
	for _, question := range brief.Pool {
		baseText += int64(utf8.RuneCountInString(question))
	}
	var inputText, inputAudio int64
	for turn := range int64(minutes) {
		// 按每分钟一轮、两次回复、每轮累计约 45 秒音频估算。
		inputAudio += 2 * min((turn+1)*45, 600) * estimatedAudioTokensPerSecond
		inputText += 2 * min(baseText+turn*120, 196608)
	}
	usage := realtimeUsage{
		InputTokens:  baseText + inputText + inputAudio,
		OutputTokens: int64(minutes+1) * (50 + 10*estimatedAudioTokensPerSecond),
		Input:        &tokenDetails{Audio: inputAudio},
		Output:       &tokenDetails{Audio: int64(minutes+1) * 10 * estimatedAudioTokensPerSecond},
	}
	out.VoiceMicroCNY = priceCost(settings.price, &usage)
	out.TotalMicroCNY = addCost(slow, out.VoiceMicroCNY)
	return out
}

func addCost(a, b int64) int64 {
	if b > math.MaxInt64-a {
		return math.MaxInt64
	}
	return a + b
}

type tokenDetails struct {
	Text  int64 `json:"text_tokens"`
	Audio int64 `json:"audio_tokens"`
}

type realtimeUsage struct {
	InputTokens  int64         `json:"input_tokens"`
	OutputTokens int64         `json:"output_tokens"`
	Input        *tokenDetails `json:"input_tokens_details"`
	Output       *tokenDetails `json:"output_tokens_details"`
}

func (u *realtimeUsage) priceable() bool {
	return u != nil && (u.InputTokens == 0 || u.Input != nil) && (u.OutputTokens == 0 || u.Output != nil)
}

func priceCost(price *RealtimePrice, usage *realtimeUsage) int64 {
	var inAudio, outAudio int64
	if usage.Input != nil {
		inAudio = min(max(usage.Input.Audio, 0), max(usage.InputTokens, 0))
	}
	if usage.Output != nil {
		outAudio = min(max(usage.Output.Audio, 0), max(usage.OutputTokens, 0))
	}
	micro := math.Round((float64(max(0, usage.InputTokens-inAudio))*float64(price.InputMicroPerMillion) +
		float64(max(0, usage.OutputTokens-outAudio))*float64(price.OutputMicroPerMillion) +
		float64(inAudio)*float64(price.InputAudioMicroPerMillion) +
		float64(outAudio)*float64(price.OutputAudioMicroPerMillion)) / 1_000_000)
	if micro >= math.Exp2(63) {
		return math.MaxInt64
	}
	return int64(micro)
}

func (x *realtimeRun) bill(response *utterance, report responseEvent) {
	event := UsageEvent{
		SessionEvent: x.run.SessionEvent, AttemptID: report.ID, Service: x.p.settings.model,
		Provider: "bailian", Billing: "api",
		Cancelled: response.interrupted || report.Status == "cancelled" || report.Status == "canceled",
	}
	if response.round != nil {
		event.RoundID = response.round.id
	}
	if usage := report.Usage; usage != nil {
		event.Reported = true
		event.InputTokens = max(usage.InputTokens, 0)
		event.OutputTokens = max(usage.OutputTokens, 0)
		if usage.Input != nil {
			event.InputAudioTokens = max(usage.Input.Audio, 0)
		}
		if usage.Output != nil {
			event.OutputAudioTokens = max(usage.Output.Audio, 0)
		}
	}
	var storedCost sql.NullInt64
	if price := x.p.settings.price; price != nil && report.Usage.priceable() {
		value := priceCost(price, report.Usage)
		event.CostMicroCNY = &value
		storedCost = sql.NullInt64{Int64: value, Valid: true}
		x.total = addCost(x.total, value)
	}
	event.TotalVoiceMicroCNY = x.total
	ctx, cancel := context.WithTimeout(context.WithoutCancel(x.run.ctx), 3*time.Second)
	defer cancel()
	_, err := x.s.deps.DB.InsertUsage(ctx, sqlitegen.InsertUsageParams{
		Kind: "speech", Task: "voice.realtime", Provider: event.Provider,
		Model:        sql.NullString{String: event.Service, Valid: true},
		InputTokens:  sql.NullInt64{Int64: event.InputTokens, Valid: event.Reported},
		OutputTokens: sql.NullInt64{Int64: event.OutputTokens, Valid: event.Reported},
		Currency:     "CNY", CostMicro: storedCost, CostMicroCny: storedCost,
		TraceID: x.run.SessionID + "/" + strconv.FormatBool(x.reconnected) + "/" + report.ID, CreatedAt: x.now(),
	})
	if err != nil {
		x.s.deps.Log.Error("实时语音用量入账失败")
		x.fallback = "usage"
		return
	}
	x.run.emit("usage", event)
}
