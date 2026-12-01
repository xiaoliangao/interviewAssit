package progress

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"cv/internal/apply"
	"cv/internal/jev"
)

type fakeTriage struct {
	answer   jev.Answer
	err      error
	requests []jev.Request
}

func (f *fakeTriage) Configured(context.Context) bool { return true }

func (f *fakeTriage) Decide(_ context.Context, r jev.Request) (jev.Answers, error) {
	f.requests = append(f.requests, r)
	return jev.Answers{Answers: map[string]jev.Answer{"related": f.answer}}, f.err
}

func choice(related, unrelated float64) jev.Answer {
	return jev.Answer{Type: "choice", Probabilities: map[string]float64{"related": related, "unrelated": unrelated}}
}

// 邮件分拣（12-01）：Jev 有把握说无关的不交给主模型；拿不准或 Jev 出错照常交给主模型，摘要留在识别结果里。
func TestMailTriage(t *testing.T) {
	ctx := t.Context()
	f := newFixture(t)
	triage := &fakeTriage{answer: choice(0.05, 0.95)}
	f.s.deps.Triage = triage
	app := f.app(t, "示例公司", "后端", apply.StatusApplied)

	ad := f.message(t, "email", "in", "广告", "本周热招岗位，点此查看 https://example.invalid/private-token", "[]", "", app.ID)
	must(t, f.s.Ingest(ctx, ad))
	f.runTask(t)
	row, err := f.s.message(ctx, ad)
	must(t, err)
	if !row.SignalAt.Valid || len(f.model.request) != 0 || !strings.Contains(row.Parsed.String, `"triage":"jev"`) ||
		len(f.notifications) != 0 {
		t.Fatalf("无关邮件：主模型 %d 次，通知 %d 条，识别结果 %s", len(f.model.request), len(f.notifications), row.Parsed.String)
	}
	state, _ := json.Marshal(triage.requests[0].State)
	if strings.Contains(string(state), "example.invalid") || strings.Contains(string(state), "name@") ||
		!strings.Contains(string(state), `"sender_domain":"example.com"`) || triage.requests[0].Task != triageTask {
		t.Fatalf("发给 Jev 的内容 %s", state)
	}

	for _, tt := range []struct {
		name   string
		answer jev.Answer
		err    error
	}{
		{"拿不准", choice(0.4, 0.6), nil},
		{"Jev 出错", jev.Answer{}, errors.New("无法连接 Jev")},
	} {
		triage.answer, triage.err = tt.answer, tt.err
		before := len(f.model.request)
		f.model.output = Signal{Kind: interview, Quote: "邀请参加视频一面", Summary: "示例公司邀请你参加后端岗位的视频一面。"}
		id := f.message(t, "email", "in", tt.name, "邀请参加视频一面", "[]", "", app.ID)
		must(t, f.s.Ingest(ctx, id))
		f.runTask(t)
		row, err := f.s.message(ctx, id)
		must(t, err)
		if len(f.model.request) != before+1 || !strings.Contains(row.Parsed.String, "视频一面。") || strings.Contains(row.Parsed.String, "triage") {
			t.Fatalf("%s：主模型 %d 次，识别结果 %s", tt.name, len(f.model.request)-before, row.Parsed.String)
		}
	}
	// 和求职有关的两封照常发「新回复」通知
	if len(f.notifications) != 2 {
		t.Fatalf("通知 %d 条，期望 2 条", len(f.notifications))
	}
}
