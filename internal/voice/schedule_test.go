package voice_test

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"cv/internal/followup"
	"cv/internal/store/sqlitegen"
	"cv/internal/voice"
	"cv/internal/voice/fakert"
)

const opening = "请介绍一下你的缓存项目。"
const followupQuestion = "你是怎样验证 Redis 热键分布的？"

var pcm = base64.StdEncoding.EncodeToString(make([]byte, voice.InputFrameBytes))

var pool = []string{
	opening,
	"怎样观察 QPS？",
	"你怎样验证错误率？",
	"发现缓存击穿后做了什么？",
	"如果回滚，你会看哪项指标？",
}

type examiner struct {
	examine func(context.Context, int) (followup.Outline, error)
	calls   atomic.Int32
	mu      sync.Mutex
	lines   []followup.Line
	cost    int64
	end     string
}

func (e *examiner) Prepare(context.Context, followup.MockOptions) (int64, error) { return 1, nil }
func (e *examiner) EstimateMicroCNY(context.Context, int64) (int64, error)       { return 1000, nil }
func (e *examiner) Brief(context.Context, int64) (followup.Brief, error) {
	return followup.Brief{
		Role: "后端开发", Resume: `{"experience":"在[公司1]使用 Redis"}`,
		Opening: followup.Outline{Ask: opening}, Pool: pool,
	}, nil
}

func (e *examiner) Heard(_ context.Context, _ int64, line followup.Line, cost int64) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.cost = cost
	if line.Text != "" {
		e.lines = append(e.lines, line)
	}
	return nil
}

func (e *examiner) Examine(ctx context.Context, _ int64) (followup.Outline, error) {
	call := int(e.calls.Add(1))
	if e.examine != nil {
		return e.examine(ctx, call)
	}
	return followup.Outline{Ask: followupQuestion, Turn: call}, nil
}

func (e *examiner) End(_ context.Context, _ int64, reason string) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.end = reason
	return nil
}

type account struct {
	noPrice bool
	mu      sync.Mutex
	rows    []sqlitegen.InsertUsageParams
}

func (a *account) InsertUsage(_ context.Context, row sqlitegen.InsertUsageParams) (int64, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.rows = append(a.rows, row)
	return int64(len(a.rows)), nil
}

func (a *account) GetSetting(_ context.Context, key string) (json.RawMessage, error) {
	if key != "models.prices" || a.noPrice {
		return nil, sql.ErrNoRows
	}
	return json.RawMessage(`{"qwen3.8-omni-flash-realtime":{"Currency":"CNY","InputMicroPerMillion":1500000,"OutputMicroPerMillion":4500000,"InputAudioMicroPerMillion":6000000,"OutputAudioMicroPerMillion":12000000}}`), nil
}

type secret struct {
	reads atomic.Int32
}

func (s *secret) Read() (map[string]json.RawMessage, error) {
	s.reads.Add(1)
	return map[string]json.RawMessage{"bailian": json.RawMessage(`{"api_key":"canary@example.invalid","workspace_id":"test-space"}`)}, nil
}

type harness struct {
	t        *testing.T
	fake     *fakert.Server
	path     string
	service  *voice.Service
	run      voice.StartResult
	secret   *secret
	account  *account
	examiner *examiner
	events   chan any
	seen     []any
}

func setup(t *testing.T, e *examiner, timeout int, play bool) *harness {
	t.Helper()
	h := &harness{t: t, path: filepath.Join(t.TempDir(), "requests.jsonl"), examiner: e,
		account: &account{}, secret: &secret{}, events: make(chan any, 256)}
	h.fake = fakert.New(h.path)
	t.Cleanup(h.fake.Close)
	h.service = voice.New(voice.Config{Endpoint: h.fake.URL, ExamineTimeoutMS: timeout}, func(_ string, v any) {
		if audio, ok := v.(voice.AudioEvent); play && ok {
			now := time.Now().UnixMilli()
			if audio.Seq == 0 {
				_ = h.service.MarkPlayback(audio.SessionID, audio.UtteranceID, now)
			}
			if audio.Final {
				_ = h.service.MarkPlaybackDoneAt(audio.SessionID, audio.UtteranceID, now)
			}
		}
		h.events <- v
	}, voice.Deps{
		Examiner: e, DB: h.account, Secrets: h.secret,
		Budget: voice.BudgetFunc(func(context.Context) (int64, error) { return 10_000_000, nil }),
	})
	t.Cleanup(func() { voice.Close(h.service) })
	estimate, err := h.service.Prepare(voice.Options{MaxMinutes: 3})
	if err != nil || !estimate.CanStart || !estimate.RealtimePriceKnown ||
		estimate.VoiceMicroCNY <= 0 || estimate.TotalMicroCNY != estimate.VoiceMicroCNY+1000 {
		t.Fatalf("Prepare = %+v, %v", estimate, err)
	}
	h.run, err = h.service.StartPrepared(estimate.InterviewID, voice.MicReady)
	if err != nil || h.run.State != "voice" {
		t.Fatalf("StartPrepared = %+v, %v", h.run, err)
	}
	return h
}

func wait[T any](h *harness, from int, match func(T) bool) (int, T) {
	h.t.Helper()
	timeout := time.NewTimer(3 * time.Second)
	defer timeout.Stop()
	for {
		for from < len(h.seen) {
			v, ok := h.seen[from].(T)
			from++
			if ok && match(v) {
				return from, v
			}
		}
		select {
		case v := <-h.events:
			h.seen = append(h.seen, v)
		case <-timeout.C:
			for _, event := range h.seen {
				if audio, ok := event.(voice.AudioEvent); ok {
					audio.PCMBase64 = ""
					event = audio
				}
				h.t.Logf("%+v", event)
			}
			h.t.Fatalf("未收到 %T", *new(T))
		}
	}
}

func waitLine(h *harness, from int, text string) int {
	h.t.Helper()
	i, _ := wait(h, from, func(v voice.TranscriptEvent) bool { return v.Final && v.Text == text })
	return i
}

func (h *harness) answer(frames int, space bool) {
	h.t.Helper()
	for range frames {
		if err := h.service.PushAudio(h.run.SessionID, pcm); err != nil {
			h.t.Fatal(err)
		}
	}
	if space {
		if err := h.service.AnswerDone(h.run.SessionID); err != nil {
			h.t.Fatal(err)
		}
	}
}

func (h *harness) requests() string {
	h.t.Helper()
	raw, err := os.ReadFile(h.path)
	if err != nil {
		h.t.Fatal(err)
	}
	return string(raw)
}

func TestRealtimeRounds(t *testing.T) {
	h := setup(t, &examiner{examine: func(_ context.Context, n int) (followup.Outline, error) {
		if n == 2 {
			return followup.Outline{Finish: true}, nil
		}
		return followup.Outline{Ask: followupQuestion, Turn: 1}, nil
	}}, 500, true)
	i := waitLine(h, 0, opening)
	h.answer(10, true) // 同一批音频已触发 VAD 时再按空格。
	i = waitLine(h, i, "嗯，明白。")
	i, timing := wait(h, i, func(v voice.Timing) bool {
		return v.QuestionFirstPCMDelayMS != nil
	})
	if timing.TransitionFirstPCMDelayMS == nil || timing.SaidDoneMS == 0 ||
		timing.QuestionFirstMS < timing.TransitionFirstMS {
		t.Fatalf("首包时序：%+v", timing)
	}
	i = waitLine(h, i, followupQuestion)
	if n := h.examiner.calls.Load(); n != 1 {
		t.Fatalf("空格与 VAD 合并后应只调用一次慢脑，实际 %d", n)
	}
	h.answer(4, true) // 未达到假 VAD 阈值，按空格后由 V 显式请求过渡语。
	waitLine(h, i, "谢谢你的回答，面试到这里结束。")
	_, ended := wait(h, i, func(v voice.EndEvent) bool { return v.Reason == "finished" })
	h.examiner.mu.Lock()
	defer h.examiner.mu.Unlock()
	h.account.mu.Lock()
	defer h.account.mu.Unlock()
	if len(h.account.rows) != 5 || ended.VoiceCostMicroCNY != 5*348 || h.examiner.cost != ended.VoiceCostMicroCNY {
		t.Fatalf("应有 5 行实际用量，结束及 Heard 用同一累计：%+v / %d / %d", h.account.rows, ended.VoiceCostMicroCNY, h.examiner.cost)
	}
	if h.examiner.end != "finished" || len(h.examiner.lines) != 7 ||
		h.examiner.lines[1].Who != "you" || !strings.Contains(h.examiner.lines[1].Text, "Redis") ||
		h.examiner.lines[2].Who != "interviewer" {
		t.Fatalf("定稿顺序异常：%+v，结束为 %s", h.examiner.lines, h.examiner.end)
	}
	raw := h.requests()
	for _, value := range []string{"金丝雀甲", "199 0000 0001", "canary@example.invalid", "test-space"} {
		if strings.Contains(raw, value) {
			t.Errorf("指令请求包含了禁止发送的值 %q", value)
		}
	}
	if h.secret.reads.Load() != 0 || !strings.Contains(raw, "[公司1]") ||
		!strings.Contains(raw, "当前提纲（已问过）") || !strings.Contains(raw, followupQuestion) {
		t.Fatal("假服务应收到已脱敏指令，且无需读密钥")
	}
}

func TestRealtimeExaminerFailures(t *testing.T) {
	h := setup(t, &examiner{examine: func(ctx context.Context, n int) (followup.Outline, error) {
		if n == 1 {
			<-ctx.Done()
			return followup.Outline{Ask: "迟到的提纲"}, ctx.Err()
		}
		return followup.Outline{}, errors.New("测试故障")
	}}, 50, true)
	i := waitLine(h, 0, opening)
	for n, next := range pool[1:] {
		h.answer(10, false)
		switch n {
		case 0:
			i, _ = wait(h, i, func(v voice.ExamineEvent) bool { return v.State == "timeout" })
		case 1, 2:
			i, _ = wait(h, i, func(v voice.ExamineEvent) bool { return v.State == "failed" })
		}
		i = waitLine(h, i, next)
	}
	if n := h.examiner.calls.Load(); n != 3 {
		t.Fatalf("连续三次失败后仍调用慢脑：%d 次", n)
	}
	if strings.Contains(h.requests(), "迟到的提纲") {
		t.Fatal("已超时的提纲进了指令")
	}
}

func TestRealtimeInterrupt(t *testing.T) {
	h := setup(t, &examiner{}, 500, false)
	i, audio := wait(h, 0, func(v voice.AudioEvent) bool { return v.PCMBase64 != "" })
	h.answer(1, false)
	i, _ = wait(h, i, func(v voice.StopEvent) bool { return v.UtteranceID == audio.UtteranceID && v.Reason == "speech" })
	i, _ = wait(h, i, func(v voice.UsageEvent) bool {
		return v.AttemptID == audio.UtteranceID && v.Cancelled && v.OutputTokens == 10
	})
	wait(h, i, func(v voice.TranscriptEvent) bool { return v.Final && v.Interrupted && v.Text == opening })
}

func TestRealtimeReconnectAndFallback(t *testing.T) {
	h := setup(t, &examiner{}, 500, true)
	i := waitLine(h, 0, opening)
	h.answer(10, false)
	i = waitLine(h, i, followupQuestion)
	h.fake.DropConnections()
	deadline := time.After(3 * time.Second)
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
	for !strings.Contains(h.requests(), "这是重连会话，已有 1 段定稿回答。") {
		select {
		case <-deadline:
			t.Fatal("未建立重连会话")
		case <-tick.C:
		}
	}
	h.answer(10, false)
	i = waitLine(h, i, followupQuestion)
	h.fake.DropConnections()
	wait(h, i, func(v voice.ErrorEvent) bool {
		return v.Fallback && v.Code == "connection" && v.PendingAnswer.Text == ""
	})
	h.examiner.mu.Lock()
	defer h.examiner.mu.Unlock()
	if h.examiner.end != "" || h.examiner.calls.Load() != 2 {
		t.Fatalf("断线应保留面试以供切文字，实际结束为 %s、慢脑次数为 %d", h.examiner.end, h.examiner.calls.Load())
	}
}

func TestRealtimeUnknownPriceAndBudget(t *testing.T) {
	remaining := int64(999)
	s := voice.New(voice.Config{}, nil, voice.Deps{
		Examiner: &examiner{}, DB: &account{noPrice: true},
		Budget: voice.BudgetFunc(func(context.Context) (int64, error) { return remaining, nil }),
	})
	defer voice.Close(s)
	estimate, err := s.Prepare(voice.Options{})
	if err != nil || estimate.RealtimePriceKnown || estimate.TotalMicroCNY != 1000 || estimate.CanStart {
		t.Fatalf("缺价时保留已知金额和预算判断：%+v，%v", estimate, err)
	}
	if _, err := s.StartPrepared(estimate.InterviewID, voice.MicReady); !errors.Is(err, voice.ErrBudget) {
		t.Fatalf("开场应重新检查预算：%v", err)
	}
}
