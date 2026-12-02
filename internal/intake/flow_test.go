package intake_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/intake"
	"cv/internal/llm"
	"cv/internal/llm/faux"
	"cv/internal/llm/redact"
	"cv/internal/profile"
	"cv/internal/resume"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/tasks"
)

type modelStub struct {
	db      *store.DB
	sealer  *secrets.Sealer
	gateway llm.Gateway
}

func (m modelStub) Session(ctx context.Context, scope redact.Scope) (*redact.Session, error) {
	return redact.Open(ctx, scope, m.db, m.db.Registry(m.sealer), m.sealer, redact.Options{})
}

func (m modelStub) Call(ctx context.Context, req llmcall.Request) (llmcall.Result, error) {
	session, err := m.Session(ctx, req.Scope)
	if err != nil {
		return llmcall.Result{}, err
	}
	req.Call.Restorer = session
	out, err := m.gateway.Call(ctx, req.Call)
	if err != nil {
		return llmcall.Result{}, err
	}
	result := llmcall.Result{Masked: out.Message, Model: out.Model, Usage: out.Usage, StopReason: out.StopReason}
	if req.Gate == nil {
		return result, nil
	}
	restored, err := session.Restore(string(out.JSON))
	if err != nil {
		return llmcall.Result{}, err
	}
	return result, req.Gate(ctx, restored)
}

func newFixture(t *testing.T, steps ...faux.Step) (*store.DB, *tasks.Queue, modelStub, *faux.Provider) {
	t.Helper()
	db, err := store.Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	sealer, err := secrets.NewSealer(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	provider := faux.New(steps...)
	model := llm.ModelRef{Provider: "faux", Model: "test"}
	gateway := llm.Gateway{
		Routing:   llm.Routing{Tiers: map[llm.Tier]llm.ModelRef{llm.TierFast: model, llm.TierStrong: model}},
		Providers: map[string]llm.Provider{"faux": provider},
	}
	q := tasks.New(db, tasks.Options{Now: fixedTime})
	return db, q, modelStub{db: db, sealer: sealer, gateway: gateway}, provider
}

func fixedTime() time.Time { return time.Date(2026, 11, 30, 14, 5, 0, 0, time.UTC) }

func runTask(t *testing.T, q *tasks.Queue) {
	t.Helper()
	ran, err := q.RunOne(t.Context())
	if err != nil || !ran {
		t.Fatalf("运行任务：ran=%t err=%v", ran, err)
	}
}

func TestPasteFlow(t *testing.T) {
	const source = "金丝雀甲\n199 0000 0001\ncanary@example.invalid\n网站：https://example.invalid/username\n后端实习\n某公司\n2025.07\n• 降低延迟４０％。\n• 迭代查询工具\n• 完成迁移验证\n项目甲\n• 编写说明\n某大学\n软件工程"
	const answer = `{"experiences":[
		{"kind":"work","title":"后端实习","org":"某公司","period":"2025.07","claims":[
			{"label":"延迟","text":"降低延迟40%.","involvement":"lead"},
			{"label":"查询","text":"迭代查询工具"},
			{"label":"迁移","text":"完成迁移验证"},
			{"label":"改写","text":"重构了全套查询"}]},
		{"kind":"project","title":"项目甲","claims":[{"label":"说明","text":"编写说明"}]}],
		"registry":[{"key":"profile.name","value":"⟦NAME_1⟧"},{"key":"edu[0].school","value":"某大学"},{"key":"edu[0].major","value":"软件工程"}]}`
	db, q, model, provider := newFixture(t, faux.Step{Deltas: []string{answer}})
	ctx := t.Context()
	registry := db.Registry(model.sealer)
	if err := registry.Put(ctx, "profile.name", "姓名", "manual"); err != nil {
		t.Fatal(err)
	}
	if err := registry.Put(ctx, "edu[0].school", "原有学校", "manual"); err != nil {
		t.Fatal(err)
	}
	err := db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, "INSERT INTO experiences (kind, title, org, created_at, updated_at) VALUES ('work', '后端实习', '某公司', 1, 1)")
		return nil, err
	})
	if err != nil {
		t.Fatal(err)
	}
	s := intake.New(intake.Deps{DB: db, Registry: registry, Queue: q, Caller: model, Now: fixedTime})
	pending, err := s.Paste(ctx, source)
	if err != nil || pending.Status != "reading" || pending.NeedsName {
		t.Fatalf("贴文草稿 = %+v, %v", pending, err)
	}
	path := filepath.Join(db.Layout.Imports, fmt.Sprintf("%d.txt", pending.ID))
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("原文文件权限错误：%v, %v", info, err)
	}
	runTask(t, q)
	requests := provider.Requests()
	if len(requests) != 1 {
		t.Fatalf("切分模型调用 %d 次", len(requests))
	}
	req := requests[0]
	sent := req.Messages[0].Parts[0].Text
	for _, secret := range []string{"金丝雀甲", "199 0000 0001", "canary@example.invalid", "https://example.invalid/username"} {
		if strings.Contains(sent, secret) {
			t.Fatalf("身份信息发送给了模型：%q", secret)
		}
	}
	for _, token := range []string{"⟦NAME_1⟧", "⟦PHONE_1⟧", "⟦EMAIL_1⟧", "⟦ACCOUNT_1⟧"} {
		if !strings.Contains(sent, token) {
			t.Fatalf("缺少身份占位符 %q", token)
		}
	}
	view, err := s.Get(ctx, pending.ID)
	if err != nil || view.Status != "draft" || view.Dropped != 1 || view.Text != source ||
		len(view.Draft.Experiences) != 2 || len(view.Draft.Experiences[0].Claims) != 3 || len(view.Draft.Registry) != 5 {
		t.Fatalf("切分草稿 = %+v, %v", view, err)
	}
	displays := make(map[string]string)
	for _, field := range view.Draft.Registry {
		displays[field.Key] = field.Display
	}
	if displays["profile.name"] != "•••" || displays["profile.phone"] != "199 **** 0001" || displays["profile.email"] != "****@example.invalid" {
		t.Fatalf("登记预览打码失败：%+v", displays)
	}
	assertCount(t, db, "claims", 0)
	skip, involvement := true, profile.Aware
	x := view.Draft.Experiences
	if err := s.Update(ctx, pending.ID, []intake.Edit{
		{Ref: x[0].Claims[1].Ref, Skip: &skip}, {Ref: x[0].Claims[0].Ref, Involvement: &involvement},
		{Ref: x[1].Ref, Skip: &skip},
	}); err != nil {
		t.Fatal(err)
	}
	confirmed, err := s.Confirm(ctx, pending.ID)
	want := intake.Confirmed{Reused: 1, Claims: 2, Sources: 2, Registry: 4, Conflicts: 1}
	if err != nil || confirmed != want {
		t.Fatalf("确认 = %+v, %v，期望 %+v", confirmed, err, want)
	}
	if repeated, err := s.Confirm(ctx, pending.ID); err != nil || repeated != confirmed {
		t.Fatalf("重复确认 = %+v, %v", repeated, err)
	}
	assertCount(t, db, "experiences", 1)
	assertCount(t, db, "claims", 2)
	values, err := registry.Values(ctx)
	if err != nil || values["profile.name"] != "姓名" || values["profile.phone"] != "199 0000 0001" ||
		values["profile.email"] != "canary@example.invalid" || values["edu[0].school"] != "原有学校" ||
		values["edu[1].school"] != "某大学" || values["edu[1].major"] != "软件工程" {
		t.Fatalf("登记库内容不符：%v", err)
	}
	err = db.ReadTx(ctx, func(tx *sql.Tx) error {
		var code, title, text, involvement, status, kind, ref, excerpt string
		var metric int
		err := tx.QueryRowContext(ctx, `SELECT c.code, c.title, c.text, c.involvement, c.status, c.has_metric, s.kind, s.ref, s.excerpt
			FROM claims c JOIN claim_sources s ON s.claim_id = c.id ORDER BY c.id LIMIT 1`).
			Scan(&code, &title, &text, &involvement, &status, &metric, &kind, &ref, &excerpt)
		if err == nil && (code != "E01" || title != "延迟" || text != "降低延迟４０％。" || status != "confirmed" || metric != 1 ||
			involvement != "aware" || kind != "paste" || ref != fmt.Sprintf("import:%d", pending.ID) || excerpt != text) {
			t.Fatalf("要点或出处有误：%s %s %s %s %d %s %s %s", code, title, involvement, status, metric, kind, ref, excerpt)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	list, err := s.Imports(ctx)
	if err != nil || len(list) != 0 {
		t.Fatalf("确认后草稿仍在待处理列表：%+v, %v", list, err)
	}
}

func TestPasteProjectWithRegisteredName(t *testing.T) {
	const source = "开发工具与测试\n完成数据库迁移"
	ctx := t.Context()
	db, q, model, provider := newFixture(t, faux.Step{Deltas: []string{`{"experiences":[],"registry":[]}`}})
	reg := db.Registry(model.sealer)
	if err := reg.Put(ctx, "profile.name", "金丝雀甲", "manual"); err != nil {
		t.Fatal(err)
	}
	s := intake.New(intake.Deps{DB: db, Registry: reg, Queue: q, Caller: model})
	im, err := s.Paste(ctx, source)
	if err != nil {
		t.Fatal(err)
	}
	runTask(t, q)
	view, err := s.Get(ctx, im.ID)
	sent := provider.Requests()
	if err != nil || view.Status != "draft" || view.NeedsName || len(sent) != 1 || sent[0].Messages[0].Parts[0].Text != source {
		t.Fatalf("只贴项目经历的状态 = %+v，模型调用 %d 次，%v", view.Import, len(sent), err)
	}
}

func TestContinueWithName(t *testing.T) {
	const source = "开发工具与测试\n由金丝雀甲完成。金丝雀甲参与维护。\n网站 example-person.example\n项目地址 https://example-project.example/foo/bar"
	const masked = "开发工具与测试\n由⟦NAME_1⟧完成。⟦NAME_1⟧参与维护。\n网站 ⟦ACCOUNT_1⟧\n项目地址 https://example-project.example/foo/bar"
	const project = "开发工具与测试\n完成数据库迁移"
	for _, tc := range []struct{ label, text, sent, registeredWhileWaiting, wantName string }{
		{"补填姓名出现在原文", source, masked, "", "金丝雀甲"},
		{"补填姓名未出现在原文", project, project, "", "金丝雀甲"},
		{"保留等待期间新增的登记", source, masked, "金丝雀乙", "金丝雀乙"},
	} {
		t.Run(tc.label, func(t *testing.T) {
			ctx := t.Context()
			steps := []faux.Step{{Deltas: []string{`{"experiences":[],"registry":[]}`}}}
			if tc.registeredWhileWaiting != "" {
				steps = append([]faux.Step{{Err: &llm.ProviderError{Kind: llm.ErrorRequest}}}, steps...)
			}
			db, q, model, provider := newFixture(t, steps...)
			reg := db.Registry(model.sealer)
			s := intake.New(intake.Deps{DB: db, Registry: reg, Queue: q, Caller: model})
			im, err := s.Paste(ctx, tc.text)
			if err != nil {
				t.Fatal(err)
			}
			runTask(t, q)
			view, err := s.Get(ctx, im.ID)
			if err != nil || view.Status != "failed" || !view.NeedsName || view.Error != "没认出姓名。填上姓名后继续，姓名会换成占位符再发给模型" || len(provider.Requests()) != 0 {
				t.Fatalf("缺姓名时的导入状态 = %+v，模型调用 %d 次，%v", view.Import, len(provider.Requests()), err)
			}
			if err := s.Retry(ctx, im.ID); err == nil {
				t.Fatal("缺姓名时接受了直接重试")
			}
			if err := s.ContinueWithName(ctx, im.ID, " "); err == nil {
				t.Fatal("接受了空姓名")
			}
			if tc.registeredWhileWaiting != "" {
				if err := reg.Put(ctx, "profile.name", tc.registeredWhileWaiting, "manual"); err != nil {
					t.Fatal(err)
				}
			}
			if err := s.ContinueWithName(ctx, im.ID, " 金丝雀甲 "); err != nil {
				t.Fatal(err)
			}
			if err := s.ContinueWithName(ctx, im.ID, "金丝雀甲"); err == nil {
				t.Fatal("已排队的导入再次接受了补填")
			}
			list, err := s.Imports(ctx)
			if err != nil || len(list) != 1 || list[0].Status != "reading" || list[0].NeedsName || list[0].Error != "" {
				t.Fatalf("补填后导入列表 = %+v, %v", list, err)
			}
			runTask(t, q)
			if tc.registeredWhileWaiting != "" {
				// 重新切分也必须遮盖补填的姓名，即使登记库里是另一个人。
				if err := s.Retry(ctx, im.ID); err != nil {
					t.Fatal(err)
				}
				runTask(t, q)
			}
			sent := provider.Requests()
			if len(sent) != len(steps) {
				t.Fatalf("补填后模型调用 %d 次", len(sent))
			}
			for _, req := range sent {
				if req.Messages[0].Parts[0].Text != tc.sent {
					t.Fatal("补填后发送的原文未正确脱敏")
				}
			}
			values, err := reg.Values(ctx)
			if err != nil || values["profile.name"] != tc.wantName {
				t.Fatalf("补填后登记姓名 = %q, %v", values["profile.name"], err)
			}
			view, err = s.Get(ctx, im.ID)
			if err != nil || view.Status != "draft" || view.NeedsName {
				t.Fatalf("切分后导入 = %+v, %v", view.Import, err)
			}
		})
	}
}

func TestRetryFailedSplit(t *testing.T) {
	const original = "金丝雀甲\ncanary@example.invalid\n完成数据库迁移"
	const valid = `{"experiences":[],"registry":[]}`
	const invalid = `{"experiences":[{"kind":"金丝雀甲","title":"完成数据库迁移","claims":[]}],"registry":[]}`
	// 附带的底层错误可能含原文，只能展示已经分类的原因。
	privateErr := errors.New("test-key-1234 金丝雀甲 canary@example.invalid 完成数据库迁移")
	disconnected := faux.Step{Err: errors.Join(&llm.ProviderError{
		Provider: "faux", Kind: llm.ErrorTransport, Cause: "等待响应超时，请检查接口地址和网络",
	}, privateErr)}
	badSchema := faux.Step{Deltas: []string{invalid}}
	for _, tc := range []struct {
		name   string
		failed []faux.Step
		reason string
	}{
		{"连接超时", []faux.Step{disconnected, disconnected, disconnected}, "等待响应超时，请检查接口地址和网络"},
		{"结构校验", []faux.Step{badSchema, badSchema}, "/experiences/0/kind: enum"},
		{"底层错误", []faux.Step{{Err: privateErr}}, "模型调用未完成"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			db, q, model, p := newFixture(t, append(tc.failed, faux.Step{Deltas: []string{valid}})...)
			model.gateway.RetryBase = time.Millisecond
			var warnings []string
			s := intake.New(intake.Deps{DB: db, Registry: db.Registry(model.sealer), Queue: q, Caller: model,
				Log: func(_ context.Context, _ string, level slog.Level, message string) error {
					if level == slog.LevelWarn {
						warnings = append(warnings, message)
					}
					return nil
				},
			})
			im, err := s.Paste(ctx, original)
			if err != nil {
				t.Fatal(err)
			}
			runTask(t, q)
			view, err := s.Get(ctx, im.ID)
			if err != nil || view.Status != "failed" || view.NeedsName || !strings.Contains(view.Error, tc.reason) {
				t.Fatalf("导入状态 = %+v, %v", view.Import, err)
			}
			if len(warnings) != 1 || warnings[0] != view.Error {
				t.Fatalf("WARN = %v，界面错误 = %q", warnings, view.Error)
			}
			var lastError string
			err = db.ReadTx(ctx, func(tx *sql.Tx) error {
				return tx.QueryRowContext(ctx, "SELECT last_error FROM tasks WHERE kind = ?", intake.SplitKind).Scan(&lastError)
			})
			if err != nil || lastError != view.Error {
				t.Fatalf("任务错误 = %q, %v", lastError, err)
			}
			for _, secret := range []string{"金丝雀甲", "canary@example.invalid", "完成数据库迁移", "test-key-1234"} {
				if strings.Contains(view.Error, secret) {
					t.Fatal("错误文字中含有私密内容")
				}
			}
			if err := s.Retry(ctx, im.ID); err != nil {
				t.Fatal(err)
			}
			view, err = s.Get(ctx, im.ID)
			if err != nil || view.Status != "reading" || view.Error != "" || view.Text != original {
				t.Fatalf("重试后导入状态 = %+v, %v", view.Import, err)
			}
			if err := s.Retry(ctx, im.ID); err == nil {
				t.Fatal("切分中重复排队")
			}
			runTask(t, q)
			view, err = s.Get(ctx, im.ID)
			if err != nil || view.Status != "draft" || len(p.Requests()) != len(tc.failed)+1 {
				t.Fatalf("重试结果 = %+v，调用 %d 次，%v", view.Import, len(p.Requests()), err)
			}
			if err := s.Retry(ctx, im.ID); err == nil {
				t.Fatal("待确认的草稿接受了重试")
			}
			assertCount(t, db, "imports", 1)
			assertCount(t, db, "tasks", 2)
		})
	}
}

func TestImportFileAndRejectRewrites(t *testing.T) {
	const answer = `{"experiences":[{"kind":"project","title":"开发工具与测试","claims":[{"label":"改写甲","text":"分布式调度"},{"label":"改写乙","text":"集群部署"}]}],"registry":[]}`
	db, q, model, _ := newFixture(t, faux.Step{Deltas: []string{answer}})
	path := filepath.Join(t.TempDir(), "示例.pdf")
	if err := os.WriteFile(path, []byte("模拟文件"), 0600); err != nil {
		t.Fatal(err)
	}
	save := func(ctx context.Context, path, kind, title string) (id int64, err error) {
		data, err := os.ReadFile(path)
		if err != nil || string(data) != "模拟文件" || kind != "resume" || title != "示例.pdf" {
			return 0, errors.New("归档参数错误")
		}
		err = db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
			err := tx.QueryRowContext(ctx, "INSERT INTO attachments (kind, title, path, sha256, size, created_at) VALUES (?, ?, 'example', 'example', ?, 1) RETURNING id",
				kind, title, len(data)).Scan(&id)
			return nil, err
		})
		return id, err
	}
	registry := db.Registry(model.sealer)
	if err := registry.Put(t.Context(), "profile.name", "金丝雀甲", "manual"); err != nil {
		t.Fatal(err)
	}
	s := intake.New(intake.Deps{DB: db, Registry: registry, Queue: q, Caller: model, Now: fixedTime, SaveAttachment: save,
		ReadPDF: func(context.Context, []byte) (resume.PDFReadback, error) {
			return resume.PDFReadback{Pages: []resume.PDFPage{{Text: "开发工具与测试\n整理日志\n金丝雀甲"}}}, nil
		},
	})
	file, err := s.ImportFile(t.Context(), path)
	if err != nil || file.Status != "reading" || file.AttachmentID == 0 || file.Kind != "resume" || file.Title != "示例.pdf" {
		t.Fatalf("简历导入 = %+v, %v", file, err)
	}
	runTask(t, q)
	view, err := s.Get(t.Context(), file.ID)
	if err != nil || view.Status != "failed" || view.Error != "切分结果和原文对不上" || view.Dropped != 2 {
		t.Fatalf("改写超过一半后的状态 = %+v, %v", view, err)
	}
	if err := s.Discard(t.Context(), file.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(db.Layout.Imports, fmt.Sprintf("%d.txt", file.ID))); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("丢弃后原文仍在：%v", err)
	}
	assertCount(t, db, "attachments", 1)
}

func assertCount(t *testing.T, db *store.DB, table string, want int) {
	t.Helper()
	err := db.ReadTx(t.Context(), func(tx *sql.Tx) error {
		var got int
		err := tx.QueryRowContext(t.Context(), "SELECT count(*) FROM "+table).Scan(&got)
		if err == nil && got != want {
			t.Fatalf("%s 有 %d 条，期望 %d", table, got, want)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}
