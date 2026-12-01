package applier

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/browser/page"
	"cv/internal/jobs"
	"cv/internal/llm/faux"
	"cv/internal/tasks"
)

func TestLoopStopsInCopyMode(t *testing.T) {
	for _, tc := range []struct {
		name, reason string
		steps        int
		cap, bill    int64
		requests     int
	}{
		{name: "same snapshot", reason: "stalled", cap: 20, bill: 1, requests: 3},
		{name: "step cap", reason: "step_limit", steps: 40, cap: 20, bill: 1},
		{name: "zero cost cap", reason: "cost_limit", cap: 0},
		{name: "cost metered", reason: "cost_limit", cap: 2, bill: 3, requests: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := testStore(t)
			p := &fixturePage{}
			fence := newFence(p.URL(), false)
			provider := faux.New(
				faux.Step{Deltas: []string{`{"tool":"snapshot","element":"","key":"","reason":""}`}},
				faux.Step{Deltas: []string{`{"tool":"snapshot","element":"","key":"","reason":""}`}},
				faux.Step{Deltas: []string{`{"tool":"snapshot","element":"","key":"","reason":""}`}},
			)
			s := New(Deps{DB: db, Caller: fauxCaller{provider, tc.bill}})
			r := &run{
				checkpoint: &checkpoint{Progress: Progress{ApplicationID: 1, Steps: tc.steps}, FieldsByID: map[string]*Field{}},
				slot:       &runSlot{page: p, fence: fence, flow: flowState{jobLocated: true}},
				tools:      page.New(page.Deps{Gate: safeGate{}}), cap: tc.cap, level: apply.LevelFill,
			}
			if err := s.loop(t.Context(), r); err != nil {
				t.Fatal(err)
			}
			saved, err := s.Panel(t.Context(), 1)
			if err != nil || saved.Mode != "copy" || saved.Reason != tc.reason || len(provider.Requests()) != tc.requests {
				t.Fatalf("mode=%q reason=%q requests=%d err=%v", saved.Mode, saved.Reason, len(provider.Requests()), err)
			}
		})
	}
}

type quotaPolicy struct {
	remaining int
	next      time.Time
}

func (q quotaPolicy) Automation(context.Context) (apply.Automation, error) {
	return apply.Automation{Apply: apply.LevelFill}, nil
}
func (q quotaPolicy) Quota(_ context.Context, kind string) (apply.Quota, error) {
	if kind != "apply" {
		return apply.Quota{}, errors.New("额度种类不符")
	}
	return apply.Quota{Remaining: q.remaining}, nil
}
func (q quotaPolicy) NextApplyWindow(context.Context) (time.Time, error) { return q.next, nil }

type scheduledQueue struct{ specs []tasks.Spec }

func (*scheduledQueue) RegisterWith(string, tasks.Handler, tasks.TaskOptions) {}
func (q *scheduledQueue) Enqueue(_ context.Context, s tasks.Spec) (tasks.Task, error) {
	q.specs = append(q.specs, s)
	return tasks.Task{ID: 1}, nil
}

func TestQuotaAndWindowSchedule(t *testing.T) {
	now := time.Date(2026, 11, 30, 15, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name  string
		quota quotaPolicy
		want  time.Time
	}{
		{"时段用完", quotaPolicy{remaining: 3, next: now.Add(time.Hour)}, now.Add(time.Hour)},
		{"当日用完", quotaPolicy{remaining: 0}, time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			q := &scheduledQueue{}
			s := New(Deps{DB: testStore(t), Queue: q, Policy: tc.quota, Windows: tc.quota, Now: func() time.Time { return now }})
			params := apply.ApplyParams{ApplicationID: 3, StartURL: "https://a.mokahr.com/job"}
			r := &checkpoint{Progress: Progress{ApplicationID: 3}, Trace: "trace-test"}
			if err := s.planStart(t.Context(), r, params, apply.Application{}); err != nil {
				t.Fatal(err)
			}
			if len(q.specs) != 1 || q.specs[0].RunAt != tc.want || q.specs[0].TraceID != r.Trace || q.specs[0].Platform != "moka" || r.Status != "scheduled" || r.ActionID != 0 {
				t.Fatalf("延期登记不符，进度 %+v，队列 %+v", r.Progress, q.specs)
			}
			var got apply.ApplyParams
			if err := json.Unmarshal(q.specs[0].Params, &got); err != nil || got != params {
				t.Fatal("延期未保留岗位链接", err)
			}
		})
	}
}

type openerApplications struct {
	apply.Applications
	app apply.Application
}

func (a openerApplications) Get(context.Context, int64) (apply.Application, error) {
	return a.app, nil
}

type openerJobs struct{}

func (openerJobs) Get(context.Context, int64) (jobs.JobView, error) {
	return jobs.JobView{}, nil
}

func TestHandlePassesApplicationIDToOpener(t *testing.T) {
	const applicationID int64 = 42
	const startURL = "https://jobs.example.com/engineer"
	resumeID := int64(17)
	s := New(Deps{
		DB:     testStore(t),
		Apps:   openerApplications{app: apply.Application{ID: applicationID, JobID: 23, ResumeVersionID: &resumeID, Status: apply.StatusDraft}},
		Jobs:   openerJobs{},
		Policy: quotaPolicy{},
		Tools:  page.New(page.Deps{}),
		Caller: fauxCaller{},
		Values: localValues{},
		Open: func(_ context.Context, gotID int64, gotURL string, permit func(string) bool) (browser.Page, func(), error) {
			if gotID != applicationID || gotURL != startURL || !permit(startURL) {
				t.Fatalf("打开网申页时收到投递编号 %d、地址 %q", gotID, gotURL)
			}
			return nil, nil, context.Canceled
		},
	})
	r := checkpoint{Progress: Progress{ApplicationID: applicationID, Status: "queued"}, ActionID: 9}
	if err := s.save(t.Context(), &r); err != nil {
		t.Fatal(err)
	}
	params, err := json.Marshal(apply.ApplyParams{ApplicationID: applicationID, StartURL: startURL})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Handle(t.Context(), tasks.Task{ID: 31, Params: string(params)}); !errors.Is(err, context.Canceled) {
		t.Fatalf("任务未到达页面打开回调：%v", err)
	}
}

func TestLoginAndAssessmentArePageStates(t *testing.T) {
	for _, tc := range []struct {
		name, role string
		want       error
		kind       string
	}{
		{"请先登录", "heading", errLogin, ""},
		{"在线测评", "heading", nil, "assessment"},
		{"登录", "button", nil, ""},
	} {
		snap := page.Snapshot{Roots: []*page.Node{{Name: tc.name, Role: tc.role}}}
		err := checkState(snap, "https://a.mokahr.com/job")
		var blocked *browser.BlockedError
		if tc.kind != "" {
			if !errors.As(err, &blocked) || blocked.Kind != tc.kind {
				t.Fatalf("%q 未报告挡路：%v", tc.name, err)
			}
		} else if !errors.Is(err, tc.want) {
			t.Fatalf("%q 返回 %v，预期 %v", tc.name, err, tc.want)
		}
	}
}
