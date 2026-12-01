package voice

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"cv/internal/store/sqlitegen"
)

type realtimeSettings struct {
	model, voice string
	silenceMS    int
	examine      time.Duration
}

func (s *Service) settings(ctx context.Context) (realtimeSettings, error) {
	model, voice := s.config.RealtimeModel, s.config.RealtimeVoice
	silence, timeout := s.config.SilenceMS, s.config.ExamineTimeoutMS
	if s.deps.Settings != nil {
		for _, setting := range []struct {
			key string
			dst any
		}{
			{"voice.realtime_model", &model},
			{"voice.realtime_voice", &voice},
			{"voice.vad_silence_ms", &silence},
			{"voice.examine_timeout_ms", &timeout},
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
	return realtimeSettings{model: model, voice: voice, silenceMS: silence, examine: time.Duration(timeout) * time.Millisecond}, nil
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

func (x *realtimeRun) recordUsage(response *utterance, report responseEvent) {
	event := UsageEvent{
		SessionEvent: x.run.SessionEvent, AttemptID: report.ID, Service: x.p.settings.model,
		Provider:  "bailian",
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
	ctx, cancel := context.WithTimeout(context.WithoutCancel(x.run.ctx), 3*time.Second)
	defer cancel()
	_, err := x.s.deps.DB.InsertUsage(ctx, sqlitegen.InsertUsageParams{
		Kind: "speech", Task: "voice.realtime", Provider: event.Provider,
		Model:        sql.NullString{String: event.Service, Valid: true},
		InputTokens:  sql.NullInt64{Int64: event.InputTokens, Valid: event.Reported},
		OutputTokens: sql.NullInt64{Int64: event.OutputTokens, Valid: event.Reported},
		TraceID:      x.run.SessionID + "/" + strconv.FormatBool(x.reconnected) + "/" + report.ID, CreatedAt: x.now(),
	})
	if err != nil {
		x.s.deps.Log.Error("保存实时语音用量失败")
		x.fallback = "usage"
		return
	}
	x.run.emit("usage", event)
}
