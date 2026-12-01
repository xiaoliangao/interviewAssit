package interview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"

	"cv/internal/core/llmcall"
	"cv/internal/followup"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/secrets"
	"cv/internal/store"
)

type examTestCaller struct {
	callerFunc
	db     *store.DB
	sealer *secrets.Sealer
}

func (c examTestCaller) Session(ctx context.Context, scope redact.Scope) (*redact.Session, error) {
	return redact.Open(ctx, scope, c.db, c.db.Registry(c.sealer), c.sealer,
		redact.Options{Organizations: []string{"金丝雀公司"}, Schools: []string{"金丝雀学校"}})
}

func useExaminerCaller(t *testing.T, h *harness, call callerFunc) *store.Registry {
	t.Helper()
	sealer, err := secrets.NewSealer(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	h.service.deps.Caller = examTestCaller{call, h.db, sealer}
	return h.db.Registry(sealer)
}

func examJSON(output string, cost int64) llmcall.Result {
	return llmcall.Result{Masked: llm.Message{Role: llm.RoleAssistant, Parts: []llm.Part{{Text: output}}},
		CostMicroCNY: &cost}
}

func readExamState(t *testing.T, h *harness, id int64) mockState {
	t.Helper()
	row, err := h.service.row(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	state, err := mock(row)
	if err != nil {
		t.Fatal(err)
	}
	return state
}

func TestVoiceExaminerRedaction(t *testing.T) {
	const canaries = "金丝雀甲 199 0000 0001 canary@example.invalid 金丝雀学校 金丝雀公司"
	assertMasked := func(text string) {
		t.Helper()
		for _, secret := range []string{"金丝雀甲", "199 0000 0001", "canary@example.invalid", "金丝雀学校", "金丝雀公司"} {
			if strings.Contains(text, secret) {
				t.Fatalf("未脱敏的请求包含 %q", secret)
			}
		}
		for _, token := range []string{"⟦NAME_1⟧", "⟦PHONE_1⟧", "⟦EMAIL_1⟧", "⟦SCHOOL_1⟧", "⟦ORG_1⟧"} {
			if !strings.Contains(text, token) {
				t.Errorf("缺少占位符 %q", token)
			}
		}
	}
	calls := 0
	var id int64
	caller := func(_ context.Context, req llmcall.Request) (llmcall.Result, error) {
		calls++
		if req.Scope != interviewScope(id) || req.Call.Task != llm.TaskExaminer || !req.Background ||
			len(req.Call.OutputSchema) == 0 || req.Call.MaxTokens != examinerOutputTokens {
			t.Errorf("主考官请求设置不正确：%+v", req.Scope)
		}
		assertMasked(req.Call.Messages[0].Parts[0].Text)
		result := examJSON(`{"gaps":["⟦NAME_1⟧ 统计口径不清楚"],"ask":"在金丝雀公司如何测量 QPS？","action":"followup","claim_code":"E05","pool_index":-1}`, 7)
		result.JSON = json.RawMessage(`{"gaps":["金丝雀甲"],"ask":"还原后的内容"}`)
		return result, nil
	}
	h := makeHarness(t, caller, nil)
	registry := useExaminerCaller(t, h, caller)
	ctx := t.Context()
	for key, value := range map[string]string{"name": "金丝雀甲", "phone": "199 0000 0001", "email": "canary@example.invalid"} {
		if err := registry.Put(ctx, key, value, "test"); err != nil {
			t.Fatal(err)
		}
	}
	if err := h.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, "UPDATE claims SET text = ? WHERE code = 'E05'", "Redis 压测："+canaries)
		return nil, err
	}); err != nil {
		t.Fatal(err)
	}
	voice := h.service.Examiner()
	appID := int64(1)
	var err error
	id, err = voice.Prepare(ctx, followup.MockOptions{Mode: "voice", ApplicationID: &appID})
	if err != nil {
		t.Fatal(err)
	}
	if err := h.service.updateMock(ctx, id, false, func(state *mockState) {
		state.Pool = []PoolQuestion{{Text: "Redis 如何验证？" + canaries, Technology: "Redis"}}
	}); err != nil {
		t.Fatal(err)
	}
	var logged followup.Brief
	h.service.deps.RecordVoiceBrief = func(_ context.Context, brief followup.Brief) error {
		logged = brief
		return nil
	}
	brief, err := voice.Brief(ctx, id)
	if err != nil || brief.Role != "示例公司 · 后端开发 · 模拟面试" || brief.MaxMinutes != 45 || calls != 0 {
		t.Fatalf("brief = %+v, calls = %d, err = %v", brief, calls, err)
	}
	if !reflect.DeepEqual(brief, logged) {
		t.Fatal("开场请求与审计记录不同")
	}
	assertMasked(brief.Resume)
	assertMasked(strings.Join(brief.Pool, " "))
	assertMasked(brief.Opening.Ask)
	for _, line := range []followup.Line{{Who: "interviewer", Text: "怎样验证 Redis？"}, {Who: "you", Text: canaries}} {
		if err := voice.Heard(ctx, id, line, 0); err != nil {
			t.Fatal(err)
		}
	}
	outline, err := voice.Examine(ctx, id)
	if err != nil || calls != 1 || outline.Ask != "在⟦ORG_1⟧如何测量 QPS？" ||
		!slices.Equal(outline.Gaps, []string{"⟦NAME_1⟧ 统计口径不清楚"}) {
		t.Fatalf("outline = %+v, calls = %d, err = %v", outline, calls, err)
	}
	transcript, err := h.service.Transcript(ctx, id)
	if err != nil || len(transcript.Lines) != 2 || transcript.Lines[1].Text != canaries {
		t.Fatalf("transcript = %+v, err = %v", transcript, err)
	}
}

func TestVoiceExaminerCoverageAndFinish(t *testing.T) {
	outputs := []string{
		`{"gaps":["测量口径不明"],"ask":"QPS 是怎么测的？","action":"followup","claim_code":"E05","pool_index":-1}`,
		`{"gaps":[],"ask":"换一道题，核对回切方案。","action":"new","claim_code":"E07","pool_index":-1}`,
		`{"gaps":[],"ask":"","action":"finish","claim_code":"","pool_index":-1}`,
	}
	calls := 0
	caller := func(_ context.Context, req llmcall.Request) (llmcall.Result, error) {
		if req.Call.Task != llm.TaskExaminer || calls >= len(outputs) {
			t.Fatalf("意外的模型调用：%s", req.Call.Task)
		}
		calls++
		return examJSON(outputs[calls-1], 5), nil
	}
	h := makeHarness(t, caller, nil)
	useExaminerCaller(t, h, caller)
	ctx := t.Context()
	voice := h.service.Examiner()
	id, err := voice.Prepare(ctx, followup.MockOptions{Mode: "voice"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := voice.Brief(ctx, id); err != nil {
		t.Fatal(err)
	}
	hear := func(who, text string, start, end int64, interrupted bool) {
		t.Helper()
		if err := voice.Heard(ctx, id, followup.Line{Who: who, Text: text, StartMs: start, EndMs: end, Interrupted: interrupted}, 7); err != nil {
			t.Fatal(err)
		}
	}
	hear("interviewer", "项目中亲手做了什么？", 20, 30, false)
	hear("you", "测出了 4k QPS。", 31, 40, false)
	outline, err := voice.Examine(ctx, id)
	if err != nil || outline.Turn != 1 || outline.Finish || outline.Ask != "QPS 是怎么测的？" {
		t.Fatalf("outline = %+v, err = %v", outline, err)
	}
	if replay, err := voice.Examine(ctx, id); err != nil || calls != 1 || !reflect.DeepEqual(replay, outline) {
		t.Fatalf("重复分析 = %+v, calls = %d, err = %v", replay, calls, err)
	}
	// 过渡语可能晚于提纲回到调度层，也可能与上一段时间重叠。
	hear("interviewer", "嗯，明白。", 39, 42, false)
	hear("you", "用固定并发做了回放。", 44, 60, false)
	hear("interviewer", "QPS 是怎么测的？", 43, 55, true)
	if outline, err = voice.Examine(ctx, id); err != nil || outline.Turn != 2 || outline.Finish {
		t.Fatalf("outline = %+v, err = %v", outline, err)
	}
	hear("interviewer", "说说服务回切。", 62, 70, false)
	hear("you", "先做灰度。", 72, 80, false)
	if outline, err = voice.Examine(ctx, id); err != nil || outline.Turn != 3 || !outline.Finish || outline.Reason != "finished" {
		t.Fatalf("outline = %+v, err = %v", outline, err)
	}
	state := readExamState(t, h, id)
	items := coverage(state, 0)
	if len(state.VoiceExams) != 3 || state.ModelCost != 15 || state.VoiceCost != 7 ||
		items[0].Questions != 2 || items[0].FollowUps != 1 || items[1].Questions != 1 {
		t.Fatalf("状态 = %+v, 覆盖 = %+v", state, items)
	}
	transcript, err := h.service.Transcript(ctx, id)
	if err != nil || len(transcript.Lines) != 7 || !transcript.Lines[4].Interrupted ||
		transcript.Lines[3].StartMs != 44 || transcript.Lines[3].Speaker != "candidate" {
		t.Fatalf("transcript = %+v, err = %v", transcript, err)
	}
	questions := engagedQuestions(state, transcript)
	if len(questions) != 3 || questions[1].Question != "QPS 是怎么测的？" || questions[1].Answer != "用固定并发做了回放。" {
		t.Fatalf("复盘问答 = %+v", questions)
	}
}

func TestVoiceExaminerLimitsAndCancellation(t *testing.T) {
	for _, reason := range []string{"time_limit", "cost_limit", "cancel"} {
		t.Run(reason, func(t *testing.T) {
			started := make(chan struct{})
			caller := func(ctx context.Context, _ llmcall.Request) (llmcall.Result, error) {
				if reason != "cancel" {
					t.Error("达到上限后仍调用主考官")
					return llmcall.Result{}, nil
				}
				close(started)
				<-ctx.Done()
				return examJSON(`{"gaps":["迟到的结果"],"ask":"迟到的问题","action":"followup","claim_code":"E05","pool_index":-1}`, 12), nil
			}
			h := makeHarness(t, caller, nil)
			useExaminerCaller(t, h, caller)
			ctx := t.Context()
			voice := h.service.Examiner()
			id, err := voice.Prepare(ctx, followup.MockOptions{Mode: "voice", MaxMinutes: 1, MaxCostMicroCNY: 20})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := voice.Brief(ctx, id); err != nil {
				t.Fatal(err)
			}
			for _, line := range []followup.Line{{Who: "interviewer", Text: "怎样测量？"}, {Who: "you", Text: "有固定并发。"}} {
				if err := voice.Heard(ctx, id, line, 5); err != nil {
					t.Fatal(err)
				}
			}
			switch reason {
			case "time_limit":
				h.now.Add(60_000)
			case "cost_limit":
				for _, cost := range []int64{20, 9} {
					if err := voice.Heard(ctx, id, followup.Line{}, cost); err != nil {
						t.Fatal(err)
					}
				}
			case "cancel":
				before := readExamState(t, h, id)
				run, cancel := context.WithCancel(ctx)
				defer cancel()
				done := make(chan error, 1)
				go func() {
					_, err := voice.Examine(run, id)
					done <- err
				}()
				<-started
				if _, err := voice.Examine(ctx, id); !errors.Is(err, ErrTurnInProgress) {
					t.Errorf("并发结果 = %v", err)
				}
				cancel()
				if err := <-done; !errors.Is(err, context.Canceled) {
					t.Fatalf("取消结果 = %v", err)
				}
				after := readExamState(t, h, id)
				before.ModelCost = 12
				if !reflect.DeepEqual(before, after) {
					t.Fatalf("取消后未保留原状态或未记账：%+v", after)
				}
				return
			}
			if limit, err := h.service.VoiceLimit(ctx, id); err != nil || limit != reason {
				t.Fatalf("语音上限 = %q, err = %v", limit, err)
			}
			outline, err := voice.Examine(ctx, id)
			if err != nil || !outline.Finish || outline.Reason != reason {
				t.Fatalf("outline = %+v, err = %v", outline, err)
			}
		})
	}
}

func TestVoiceExaminerSwitchToText(t *testing.T) {
	caller := func(_ context.Context, req llmcall.Request) (llmcall.Result, error) {
		switch req.Call.Task {
		case llm.TaskExaminer:
			return examJSON(`{"gaps":["缺少测量口径"],"ask":"QPS 是怎么测的？","action":"followup","claim_code":"E05","pool_index":-1}`, 2), nil
		case llm.TaskInterviewer:
			data := req.Call.Messages[0].Parts[0].Text
			if !strings.Contains(data, "语音回答") || !strings.Contains(data, "缺少测量口径") {
				t.Error("文字追问没有接上语音转写及评估")
			}
			return llmcall.Result{}, emitScript(req, "【E07 new 0】\n", "怎样回切？")
		default:
			return modelJSON(`{"guidance":"核对验证方法"}`), nil
		}
	}
	h := makeHarness(t, caller, nil)
	useExaminerCaller(t, h, caller)
	ctx := t.Context()
	voice := h.service.Examiner()
	id, err := voice.Prepare(ctx, followup.MockOptions{Mode: "voice"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := voice.Brief(ctx, id); err != nil {
		t.Fatal(err)
	}
	for _, line := range []followup.Line{{Who: "interviewer", Text: "怎样测量？"}, {Who: "you", Text: "语音回答"}} {
		if err := voice.Heard(ctx, id, line, 3); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := voice.Examine(ctx, id); err != nil {
		t.Fatal(err)
	}
	if err := voice.Heard(ctx, id, followup.Line{Who: "interviewer", Text: "QPS 是怎么测的？"}, 5); err != nil {
		t.Fatal(err)
	}
	if err := h.service.SwitchToText(ctx, id); err != nil {
		t.Fatal(err)
	}
	if _, err := h.service.Turn(ctx, id, followup.Answer{Text: "文字回答"}, nil); err != nil {
		t.Fatal(err)
	}
	transcript, err := h.service.Transcript(ctx, id)
	var spoken []string
	for _, line := range transcript.Lines {
		spoken = append(spoken, line.Text)
	}
	if err != nil || !slices.Equal(spoken, []string{"怎样测量？", "语音回答", "QPS 是怎么测的？", "文字回答", "怎样回切？"}) {
		t.Fatalf("切换后转写为 %v，err = %v", spoken, err)
	}
	state := readExamState(t, h, id)
	items := coverage(state, 0)
	if state.Options.Mode != "text" || state.VoiceCost != 5 || items[0].Questions != 2 || items[1].Questions != 1 {
		t.Fatalf("切换后状态 = %+v，覆盖 = %+v", state, items)
	}
}
