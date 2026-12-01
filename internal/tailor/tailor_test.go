package tailor

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"cv/internal/apply"
	"cv/internal/core/llmcall"
	"cv/internal/gates"
	"cv/internal/jobs"
	"cv/internal/llm"
	"cv/internal/profile"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/tasks"
)

const canaryName = "金丝雀甲"
const canaryPhone = "199 0000 0001"
const canaryEmail = "canary@example.invalid"
const canarySchool = "金丝雀学院"

type fixture struct {
	db       *store.DB
	profile  *profile.Service
	registry *store.Registry
	jobs     *jobs.Service
	queue    *tasks.Queue
	target   profile.Target
	jobID    int64
}

func newFixture(t *testing.T) fixture {
	t.Helper()
	ctx := t.Context()
	db, err := store.Open(ctx, t.TempDir())
	must(t, err)
	t.Cleanup(func() { _ = db.Close() })
	sealer, err := secrets.NewSealer(bytes.Repeat([]byte{7}, 32))
	must(t, err)
	registry := db.Registry(sealer)
	person := profile.New(profile.Deps{DB: db, Registry: registry})
	target, err := person.CreateTarget(ctx, "后端开发", profile.Campus)
	must(t, err)
	queue := tasks.New(db, tasks.Options{Probe: func(context.Context) bool { return true }})
	jobService := jobs.New(jobs.Deps{DB: db, Queue: queue})
	added, err := jobService.Upsert(ctx, []jobs.Posting{{
		Platform: jobs.PlatformFeishu, ExternalID: "fixture", Company: "示例公司", Title: "后端开发",
		Detail: jobs.Full, Source: jobs.FromCollect, SourceRef: "fixture",
		JD: "开发服务端工具。外部资料：" + canarySchool + " " + canaryPhone + " " + canaryEmail + " " + canaryName,
	}})
	must(t, err)
	for key, value := range map[string]string{
		"profile.name": canaryName, "profile.phone": canaryPhone, "profile.email": canaryEmail,
		"profile.github": "github.com/username", "edu[0].school": canarySchool, "edu[0].degree": "本科",
		"edu[0].major": "计算机科学", "edu[0].start": "2022.09", "edu[0].end": "2026.06",
	} {
		must(t, registry.Put(ctx, key, value, "fixture"))
	}
	put(t, db, `INSERT INTO experiences (id, kind, title, org, period, created_at, updated_at)
		VALUES (1,'work','后端实习','示例科技','2025.07–2025.10',0,0),
		(2,'project','Cache Project','','2024.08–2024.12',0,0), (3,'award','程序设计奖','','2024.06',0,0)`)
	put(t, db, `INSERT INTO claims (id, experience_id, code, text, involvement, status, created_at, updated_at)
		VALUES (1,1,'E01','参与压测，耗时 500ms','member','confirmed',0,0),
		(2,1,'E02','协助编写回归测试','member','confirmed',0,0),
		(3,2,'E03','参与整理服务文档','member','confirmed',0,0),
		(4,1,'E04','不应出现的待确认文字','member','pending',0,0),
		(5,3,'E05','校级竞赛获奖','member','confirmed',0,0)`)
	return fixture{db, person, registry, jobService, queue, target, added.Added[0]}
}

func (f fixture) deps() Deps {
	return Deps{DB: f.db, Queue: f.queue, Profile: f.profile, Jobs: f.jobs, Gate: gates.New(), Registry: f.registry}
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func put(t *testing.T, db *store.DB, query string, args ...any) {
	t.Helper()
	ctx := t.Context()
	must(t, db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, query, args...)
		return nil, err
	}))
}

type callerFunc func(context.Context, llmcall.Request) (llmcall.Result, error)

func (call callerFunc) Call(ctx context.Context, req llmcall.Request) (llmcall.Result, error) {
	return call(ctx, req)
}

func TestDraftReviewAndOneRepair(t *testing.T) {
	f := newFixture(t)
	ctx := t.Context()
	deps := f.deps()
	var calls []llm.Task
	deps.Caller = callerFunc(func(_ context.Context, req llmcall.Request) (llmcall.Result, error) {
		calls = append(calls, req.Call.Task)
		if !req.Background || len(req.Call.Tools) != 0 || !json.Valid(req.Call.OutputSchema) {
			t.Fatal("缺少结构化输出或调用约束")
		}
		for _, part := range req.Call.Messages[0].Parts {
			for _, sentinel := range []string{canaryName, canaryPhone, canaryEmail, canarySchool, "不应出现的待确认文字"} {
				if strings.Contains(part.Text, sentinel) {
					t.Fatal("外发数据含登记值或未确认要点")
				}
			}
		}
		if !strings.Contains(req.Call.Messages[0].Parts[0].Text, "external_jd") ||
			!strings.Contains(req.Call.Messages[0].Parts[1].Text, "master_sections") {
			t.Fatal("岗位原文和母版未按资料块提供")
		}
		var body string
		switch len(calls) {
		case 1:
			body = `{"lines":[
				{"id":"E01","text":"参与压测，耗时 500ms","claim_codes":["E99"],"op":"reword"},
				{"id":"E02","text":"协助编写回归测试","claim_codes":["E02"],"op":"keep"},
				{"id":"E03","text":"参与整理服务文档","claim_codes":["E03"],"op":"keep"},
				{"id":"E05","text":"校级竞赛获奖","claim_codes":["E99"],"op":"reword"}],
				"summary":[
				  {"id":"summary-1","text":"协助编写回归测试","claim_codes":["E02"],"op":"reword"},
				  {"id":"summary-2","text":"编写 17 条回归测试，邮箱 name@example.com","claim_codes":["E02"],"op":"reword"}],
				"skills":[{"id":"skill-1","text":"回归测试","claim_codes":["E02"],"op":"reword"}]}`
		case 2:
			body = `{"edits":[
				{"id":"E02","action":"downgrade","text":"协助编写回归测试并管理团队","reason":"无效"},
				{"id":"E03","action":"downgrade","text":"协助整理服务文档","reason":"表达保守"},
				{"id":"E99","action":"downgrade","text":"新增内容","reason":"无效"}]}`
		case 3:
			if part := req.Call.Messages[0].Parts[2].Text; !strings.Contains(part, "repair") || !strings.Contains(part, "E01") {
				t.Fatal("重写缺少原行和标记")
			}
			body = `{"lines":[
				{"id":"E01","text":"参与压测，耗时 900ms","claim_codes":["E01"],"op":"reword"},
				{"id":"E02","text":"管理团队","claim_codes":["E02"],"op":"reword"},
				{"id":"E05","text":"校级竞赛获奖","claim_codes":["E99"],"op":"reword"}],
				"summary":[{"id":"summary-2","text":"编写 19 条回归测试，邮箱 name@example.com","claim_codes":["E02"],"op":"reword"}],
				"skills":[]}`
		default:
			t.Fatal("超过一次重写")
		}
		return llmcall.Result{JSON: json.RawMessage(body)}, nil
	})
	s := New(deps)
	task := tasks.Task{ID: 123, Params: fmt.Sprintf(`{"job_id":%d,"target_id":%d}`, f.jobID, f.target.ID)}
	must(t, s.runDraft(ctx, task))
	id, err := s.DraftResult(ctx, task.ID)
	must(t, err)
	must(t, s.runDraft(ctx, task))
	if !slices.Equal(calls, []llm.Task{llm.TaskResumeRewrite, llm.TaskResumeReview, llm.TaskResumeRewrite}) {
		t.Fatal(calls)
	}
	got, err := s.Get(ctx, id)
	must(t, err)
	if got.Kind != "tailored" || *got.ParentID != f.target.MasterID || *got.JobID != f.jobID || got.Template != "classic" {
		t.Fatalf("版本归属或母版版式错误：%+v", got)
	}
	lines := collectLines(got.Content)
	if soft := lines["E01"]; soft.Status != Marked || soft.Op != apply.OpReword ||
		!slices.Equal(soft.ClaimCodes, []string{"E01"}) ||
		!slices.ContainsFunc(soft.Findings, func(f apply.Finding) bool {
			return f.Gate == apply.GateNewNumber && f.Token == "900ms" && !f.Hard
		}) {
		t.Fatalf("重写后仅有软标记的行应保留给用户处理：%+v", soft)
	}
	if hard := lines["E05"]; hard.Status != Deleted || hard.Op != apply.OpDelete ||
		!slices.Equal(hard.ClaimCodes, []string{"E05"}) ||
		!slices.ContainsFunc(hard.Findings, func(f apply.Finding) bool { return f.Hard }) {
		t.Fatalf("重写后仍有硬标记的行应删除：%+v", hard)
	}
	if mixed := lines["summary-2"]; mixed.Status != Deleted || mixed.Op != apply.OpDelete ||
		!slices.ContainsFunc(mixed.Findings, func(f apply.Finding) bool { return f.Gate == apply.GateNewContact }) ||
		!slices.ContainsFunc(mixed.Findings, func(f apply.Finding) bool { return f.Gate == apply.GateNewNumber }) {
		t.Fatalf("同时有软标记和未经确认联系信息的行应删除：%+v", mixed)
	}
	if lines["E02"].Text != "协助编写回归测试" || lines["E03"].Text != "协助整理服务文档" || lines["E99"].ID != "" {
		t.Fatalf("审稿或重写变更超出允许范围：%+v", lines)
	}
	if got.Content.Summary[0].ClaimCodes[0] != "E02" || got.Content.Skills[0].ClaimCodes[0] != "E02" {
		t.Fatal("摘要/技能的要点引用没有保存")
	}
	must(t, s.EditLine(ctx, id, "E02", "协助编写 17 条回归测试"))
	version, err := s.Get(ctx, id)
	must(t, err)
	if lines := collectLines(version.Content); lines["E02"].Status != Marked {
		t.Fatal("手工改写缺出处时未标记")
	}
	line := collectLines(version.Content)["E02"]
	for _, finding := range line.Findings {
		if finding.Gate == apply.GateNewNumber {
			must(t, s.ReleaseOnce(ctx, id, MarkRef{LineID: "E02", Gate: finding.Gate, Token: finding.Token}))
		}
	}
	version, err = s.Get(ctx, id)
	must(t, err)
	if l := collectLines(version.Content)["E02"]; l.Status != Normal || len(l.Releases) == 0 {
		t.Fatalf("单行放行仍有标记：%+v", l)
	}
	must(t, s.ReturnOriginal(ctx, id, "E02"))
	version, err = s.Get(ctx, id)
	must(t, err)
	if l := collectLines(version.Content)["E02"]; l.Text != "协助编写回归测试" || len(l.Releases) != 0 {
		t.Fatalf("退回原词后没有清空已作废的放行：%+v", l)
	}

	must(t, s.EditLine(ctx, id, "E01", "参与压测，耗时 600ms"))
	version, err = s.Get(ctx, id)
	must(t, err)
	line = collectLines(version.Content)["E01"]
	numbers := slices.IndexFunc(line.Findings, func(f apply.Finding) bool {
		return f.Gate == apply.GateNewNumber && f.Token == "600ms"
	})
	if numbers < 0 {
		t.Fatal("补进要点之前应该有新数字标记")
	}
	must(t, s.ConfirmClaim(ctx, id, ClaimConfirmation{
		Mark:      MarkRef{LineID: "E01", Gate: apply.GateNewNumber, Token: "600ms"},
		ClaimCode: "E01", Text: "参与压测，耗时 600ms",
	}))
	experiences, err := f.profile.Experiences(ctx)
	must(t, err)
	if claim := experiences[0].Claims[0]; !slices.ContainsFunc(claim.Sources, func(source profile.Source) bool {
		return source.Name == "你确认的" && source.Excerpt == "参与压测，耗时 600ms"
	}) {
		t.Fatal("经历库没有记录‘你确认的’出处")
	}

	must(t, s.UpdateMaster(ctx, f.target.MasterID, MasterEdit{ClaimIDs: []int64{3, 2}}))
	stale, err := s.Get(ctx, id)
	must(t, err)
	if !stale.MasterUpdated || collectLines(stale.Content)["E01"].ID == "" {
		t.Fatal("母版修改应只提示同步")
	}
	must(t, s.SyncMaster(ctx, id))
	synced, err := s.Get(ctx, id)
	must(t, err)
	if synced.MasterUpdated || !slices.Equal(synced.Content.ClaimIDs, []int64{3, 2}) {
		t.Fatalf("同步后的要点不正确：%+v", synced.Content)
	}
	must(t, s.Freeze(ctx, id))
	must(t, s.Freeze(ctx, id))
	must(t, s.UpdateMaster(ctx, f.target.MasterID, MasterEdit{ClaimIDs: []int64{1}}))
	frozen, err := s.Get(ctx, id)
	must(t, err)
	if frozen.FrozenAt == nil || frozen.MasterUpdated || !slices.Equal(frozen.Content.ClaimIDs, []int64{3, 2}) {
		t.Fatal("已冻结版本变化")
	}
	for _, err := range []error{
		s.SyncMaster(ctx, id), s.EditLine(ctx, id, "E02", "希望追加"),
		s.SetFormat(ctx, id, "twocol", 2), s.ReturnOriginal(ctx, id, "E02"),
	} {
		if !errors.Is(err, ErrFrozen) {
			t.Fatalf("冻结后编辑应拒绝，得到 %v", err)
		}
	}
}

func collectLines(content Content) map[string]Line {
	lines := make(map[string]Line)
	foreachLine(&content, func(_ apply.TextKind, line *Line) { lines[line.ID] = *line })
	return lines
}

func TestLiteralNumbers(t *testing.T) {
	for _, tc := range []struct{ from, text, token string }{
		{"耗时 500ms", "延迟 500ms", ""},
		{"耗时 500ms", "延迟 0.5s", "0.5s"},
		{"降低 51.8%", "降低 52%", "52%"},
		{"处理 120 条", "处理 20 条", "20 条"},
		{"覆盖三次", "覆盖四次", "四次"},
		{"耗时 ５００ms", "延迟 500ms", "500ms"},
		{"耗时 500ms", "🚀 耗时 600ms", "600ms"},
		{"参与接口压测", "观察 P50、P90、P95、P99、P999 和 TP99", ""},
		{"参与接口开发", "使用 SDK2.0、Java17、Go1.22、HTTP2、sdk_2.0 和 v.1.2", ""},
		{"参与接口开发", "观察 Ｐ９９，使用 Ｊａｖａ１７ 和 ｖ．１．２", ""},
		{"峰值吞吐提到 4k QPS，耗时 300ms", "峰值吞吐提到 4k QPS，P99 降到 200ms", "200ms"},
		{"参与接口压测", "P99降到200ms", "200ms"},
		{"跟踪 P99", "覆盖 99", "99"},
		{"区间下界 100", "耗时范围 100-200ms", "-200ms"},
	} {
		got := literalNumbers(tc.text, []apply.SourceClaim{{Text: tc.from}}, nil, "E01")
		if tc.token == "" && len(got) == 0 {
			continue
		}
		if len(got) != 1 || got[0].Token != tc.token || string([]rune(tc.text)[got[0].Start:got[0].End]) != tc.token {
			t.Errorf("%q -> %q: %+v", tc.from, tc.text, got)
		}
	}
}
