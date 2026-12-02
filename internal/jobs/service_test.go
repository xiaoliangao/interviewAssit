package jobs

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"testing"
	"time"

	"cv/internal/core/proposals"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

func testService(t *testing.T, checker Checker) (context.Context, *Service, *time.Time) {
	t.Helper()
	ctx := context.Background()
	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	now := time.Date(2026, 1, 1, 9, 0, 0, 0, time.FixedZone("UTC+8", 8*60*60))
	clock := func() time.Time { return now }
	queue := tasks.New(db, tasks.Options{Now: clock, Probe: func(context.Context) bool { return true }})
	cards := proposals.New(proposals.Deps{DB: db, Now: clock})
	s := New(Deps{DB: db, Queue: queue, Proposals: cards, Checker: checker, Now: clock})
	must(t, s.Register())
	return ctx, s, &now
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func writeTestSQL(t *testing.T, db *store.DB, query string, args ...any) {
	t.Helper()
	must(t, db.Write(context.Background(), func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.Exec(query, args...)
		return nil, err
	}))
}

func readTestSQL(t *testing.T, db *store.DB, query string, args []any, dest ...any) {
	t.Helper()
	must(t, db.ReadTx(context.Background(), func(tx *sql.Tx) error {
		return tx.QueryRow(query, args...).Scan(dest...)
	}))
}

func samplePosting(id, title string) Posting {
	return Posting{
		Platform: PlatformFeishu, ExternalID: id, URL: "https://ats.example.com/jobs/" + id,
		Company: "示例有限公司", Title: title, City: "北京", JD: "负责服务端开发",
		Detail: Full, Source: FromCollect, SourceRef: "1",
	}
}

func TestUpsertIdentityAndRankTransaction(t *testing.T) {
	ctx, s, now := testService(t, nil)
	p := samplePosting("", "后端开发")
	p.URL = "https://ATS.Example.com/jobs/a/?utm_source=site&b=2&a=1#about"
	p.Fields = &JDFields{Degree: "本科"}
	p.Deadline = now.AddDate(0, 0, 7).UnixMilli()
	a, err := s.Upsert(ctx, []Posting{p})
	must(t, err)
	if len(a.Added) != 1 {
		t.Fatal(a)
	}
	id := a.Added[0]
	writeTestSQL(t, s.db, `UPDATE jobs SET jd_fields = ? WHERE id = ?`, `{"degree":"本科"}`, id)

	summary := p
	summary.URL = "https://ats.example.com/jobs/a?spm=z&a=1&b=2"
	summary.Detail, summary.JD, summary.Fields, summary.City, summary.Deadline = Summary, "摘要", nil, "", 0
	summary.Source, summary.SourceRef = FromSearch, "https://example.com/reference"
	b, err := s.Upsert(ctx, []Posting{summary})
	must(t, err)
	if !slices.Equal(b.Unchanged, []int64{id}) || len(b.Added) != 0 || len(b.Updated) != 0 {
		t.Fatal(b)
	}
	view, err := s.Get(ctx, id)
	must(t, err)
	if view.JD != p.JD || view.Detail != Full || view.JDFields == nil || view.JDFields.Degree != "本科" ||
		view.Deadline == nil || *view.Deadline != p.Deadline || view.Source != FromSearch || view.SourceRef != summary.SourceRef {
		t.Fatalf("岗位详情覆盖错误：%+v", view)
	}
	p.Title = "服务端开发"
	second := samplePosting("a", "后端测试")
	third := second
	third.Platform = PlatformMoka
	b, err = s.Upsert(ctx, []Posting{p, second, third})
	must(t, err)
	if !slices.Equal(b.Updated, []int64{id}) || len(b.Added) != 2 {
		t.Fatal(b)
	}
	var rankCount int
	var raw string
	readTestSQL(t, s.db, "SELECT count(*) FROM tasks WHERE kind = 'rank.score'", nil, &rankCount)
	readTestSQL(t, s.db, "SELECT params FROM tasks WHERE kind = 'rank.score' ORDER BY id DESC LIMIT 1", nil, &raw)
	var params RankParams
	must(t, json.Unmarshal([]byte(raw), &params))
	if rankCount != 2 || !slices.Equal(params.JobIDs, append([]int64{id}, b.Added...)) {
		t.Fatalf("打分批次：%d %s", rankCount, raw)
	}

	invalid := samplePosting("bad", "无效")
	invalid.Detail = "invalid"
	if _, err = s.Upsert(ctx, []Posting{samplePosting("rollback", "新岗位"), invalid}); err == nil {
		t.Fatal("有无效岗位时整批应回滚")
	}
	var jobCount int
	readTestSQL(t, s.db, "SELECT count(*) FROM jobs", nil, &jobCount)
	readTestSQL(t, s.db, "SELECT count(*) FROM tasks WHERE kind = 'rank.score'", nil, &rankCount)
	if jobCount != 3 || rankCount != 2 {
		t.Fatalf("整批未回滚：岗位 %d，打分任务 %d", jobCount, rankCount)
	}
}

func TestFoldSearchAndStarsPreserveScores(t *testing.T) {
	ctx, s, now := testService(t, nil)
	first, second, other := samplePosting("a", "Ｇｏ 后端开发"), samplePosting("b", "Go后端开发"), samplePosting("c", "自然语言处理算法")
	first.Company, second.Company, other.Company = "抖音", "ByteDance", "字节跳动"
	first.JD = "负责分布式服务开发"
	first.Category = "后端开发"
	second.City, other.City = " 北京 ", "深圳"
	result, err := s.Upsert(ctx, []Posting{first, second, other})
	must(t, err)
	a, b, c := result.Added[0], result.Added[1], result.Added[2]
	scoreAt := now.UnixMilli()
	writeTestSQL(t, s.db, "INSERT INTO targets (id, name, job_type, created_at, updated_at) VALUES (1,'例一','campus',0,0),(2,'例二','campus',0,0)")
	for _, fixture := range []struct {
		job, target, score, at int64
		detail                 string
	}{
		{a, 1, 95, scoreAt - 1, "{}"},
		{a, 1, 33, scoreAt, "{}"},
		{b, 1, 70, scoreAt, "{}"},
		{b, 1, 80, scoreAt, `{"resume_swing":12,"target_swing":9}`},
		{c, 1, 92, scoreAt, `{"excluded":[{"key":"city"}]}`},
		{a, 2, 90, scoreAt, "{}"},
	} {
		writeTestSQL(t, s.db, `INSERT INTO job_scores (job_id,target_id,resume_score,target_score,detail,model,prompt_version,created_at)
			VALUES (?,?,?,NULL,?,'fake','test',?)`, fixture.job, fixture.target, fixture.score, fixture.detail, fixture.at)
	}
	groups, err := s.List(ctx, Filter{})
	must(t, err)
	if len(groups) != 2 || len(groups[0].Jobs) != 2 || groups[0].Head.ID != b || groups[0].Head.ResumeSwing != 12 ||
		groups[0].Head.TargetSwing != 9 || groups[0].Head.TargetScore != nil || !groups[1].Head.Excluded {
		t.Fatalf("折叠或最新分数不正确：%+v", groups)
	}
	view, err := s.Get(ctx, b)
	must(t, err)
	if view.ScoreDetail == nil || view.ScoreDetail.ResumeSwing != 12 || len(view.Related) != 1 || view.Related[0].ID != a {
		t.Fatalf("详情关联或分数不正确：%+v", view)
	}
	groups, err = s.List(ctx, Filter{TargetID: 2, Category: "后端开发"})
	must(t, err)
	if len(groups) != 1 || groups[0].Head.ID != a {
		t.Fatal(groups)
	}
	for _, test := range []struct {
		query string
		want  []int64
	}{
		{"分布式", []int64{a}},
		{"开发", []int64{b, a, c}},
		{"%", nil},
		{`"分布式`, nil},
	} {
		groups, err := s.List(ctx, Filter{Query: test.query})
		must(t, err)
		var ids []int64
		for _, group := range groups {
			for _, member := range group.Jobs {
				ids = append(ids, member.ID)
			}
		}
		if !slices.Equal(ids, test.want) {
			t.Fatalf("%q 搜到 %v，期望 %v", test.query, ids, test.want)
		}
	}
	must(t, s.StarJob(ctx, b))
	starred, err := s.List(ctx, Filter{Starred: true})
	must(t, err)
	if len(starred) != 1 || starred[0].Head.ID != b || starred[0].Head.StarredAt == nil ||
		!reflect.DeepEqual(view.ResumeScore, starred[0].Head.ResumeScore) || starred[0].Head.ResumeSwing != view.ResumeSwing {
		t.Fatal(starred)
	}
	must(t, s.Dismiss(ctx, b))
	archived, err := s.List(ctx, Filter{Status: "archived"})
	must(t, err)
	if len(archived) != 1 || archived[0].Head.ID != b || archived[0].Head.TouchedAt == nil {
		t.Fatal(archived)
	}
	starred, err = s.List(ctx, Filter{Starred: true})
	must(t, err)
	if len(starred) != 0 {
		t.Fatal(starred)
	}
	must(t, s.Restore(ctx, b))
	must(t, s.UnstarJob(ctx, b))
	restored, err := s.Get(ctx, b)
	must(t, err)
	if restored.Status != "open" || restored.StarredAt != nil || !reflect.DeepEqual(restored.ScoreDetail, view.ScoreDetail) {
		t.Fatal(restored)
	}
	var jobs, scores int
	readTestSQL(t, s.db, "SELECT count(*) FROM jobs", nil, &jobs)
	readTestSQL(t, s.db, "SELECT count(*) FROM job_scores", nil, &scores)
	if jobs != 3 || scores != 6 {
		t.Fatalf("数据库有 %d 个岗位和 %d 条分数", jobs, scores)
	}
}

func TestRecentApplicationWithCompanyAliases(t *testing.T) {
	ctx, s, now := testService(t, nil)
	postings := []Posting{
		samplePosting("current", "后端开发"),
		samplePosting("old", "服务端老岗位"),
		samplePosting("new", "服务端新岗位"),
		samplePosting("greeted", "后端已打招呼"),
		samplePosting("frontend", "前端开发"),
		samplePosting("closed", "后端已结束"),
	}
	postings[0].Company = "示例科技有限公司"
	for i := 1; i < len(postings); i++ {
		postings[i].Company = "示例研究院"
	}
	result, err := s.Upsert(ctx, postings)
	must(t, err)
	view, err := s.Get(ctx, result.Added[0])
	must(t, err)
	writeTestSQL(t, s.db, "INSERT INTO targets (id,name,job_type,created_at,updated_at) VALUES (1,'例一','campus',0,0)")
	for i, fixture := range []struct {
		status  string
		days    int
		applied bool
	}{
		{"applied", 181, true},
		{"interviewing", 60, true},
		{"greeted", 1, false},
		{"applied", 2, true},
		{"closed", 1, false},
	} {
		at := now.AddDate(0, 0, -fixture.days).UnixMilli()
		var applied *int64
		if fixture.applied {
			applied = &at
		}
		writeTestSQL(t, s.db, `INSERT INTO applications (job_id,target_id,channel,status,applied_at,created_at,updated_at)
			VALUES (?,1,'manual',?,?,?,?)`, result.Added[i+1], fixture.status, applied, at, at)
	}
	must(t, s.SetCompanyAliases(ctx, view.CompanyID, []string{"示例研究院", "示例研究院有限公司"}))
	joined, err := s.Get(ctx, result.Added[2])
	must(t, err)
	if joined.CompanyID != view.CompanyID {
		t.Fatal(joined)
	}
	for _, test := range []struct {
		category, title, status string
		days                    int
	}{
		{"后端开发", "服务端新岗位", "interviewing", 60},
		{"前端开发", "前端开发", "applied", 2},
		{"数据", "", "", 0},
	} {
		applied, err := s.RecentApplication(ctx, view.CompanyID, test.category)
		must(t, err)
		if test.title == "" && applied == nil {
			continue
		}
		if applied == nil || applied.Title != test.title || applied.Status != test.status ||
			applied.AppliedAt != now.AddDate(0, 0, -test.days).UnixMilli() {
			t.Fatalf("%s：%+v", test.category, applied)
		}
	}
	must(t, s.db.PutSetting(ctx, RecentDaysSetting, json.RawMessage("30")))
	applied, err := s.RecentApplication(ctx, view.CompanyID, "后端开发")
	must(t, err)
	if applied != nil {
		t.Fatal(applied)
	}
	newPosting := samplePosting("alias", "Go 开发")
	newPosting.Company = "示例研究院（北京）有限公司"
	alias, err := s.Upsert(ctx, []Posting{newPosting})
	must(t, err)
	view, err = s.Get(ctx, alias.Added[0])
	must(t, err)
	if view.Company != "示例" || view.Category != "后端开发" {
		t.Fatal(view)
	}
}

type checkFunc func(context.Context, JobRef) (CheckState, error)

func (f checkFunc) Check(ctx context.Context, ref JobRef) (CheckState, error) { return f(ctx, ref) }

func TestDailyCheckAndArchive(t *testing.T) {
	state := map[string]CheckState{"closed": CheckClosed, "offline": CheckUnreachable, "page-deadline": CheckDeadline}
	calls := make(map[string]int)
	ctx, s, now := testService(t, checkFunc(func(_ context.Context, ref JobRef) (CheckState, error) {
		calls[ref.ExternalID]++
		if ref.ExternalID == "error" {
			return "", errors.New("页面未加载")
		}
		if result := state[ref.ExternalID]; result != "" {
			return result, nil
		}
		return CheckOK, nil
	}))
	ids := map[string]int64{}
	kinds := []string{"deadline", "page-deadline", "closed", "offline", "error", "stale", "starred", "applied", "touched", "boundary", "archived-greeting", "closed-application"}
	var postings []Posting
	for _, label := range kinds {
		p := samplePosting(label, "后端开发："+label)
		if label == "deadline" {
			p.Deadline = now.AddDate(0, 0, 30).UnixMilli()
		}
		postings = append(postings, p)
	}
	batch, err := s.Upsert(ctx, postings)
	must(t, err)
	for i, label := range kinds {
		ids[label] = batch.Added[i]
	}
	writeTestSQL(t, s.db, "INSERT INTO targets (id,name,job_type,created_at,updated_at) VALUES (1,'例一','campus',0,0)")
	writeTestSQL(t, s.db, "INSERT INTO applications (job_id,target_id,channel,status,created_at,updated_at) VALUES (?,1,'manual','applied',0,0)", ids["applied"])
	writeTestSQL(t, s.db, "INSERT INTO applications (job_id,target_id,channel,status,created_at,updated_at) VALUES (?,1,'manual','draft',0,0)", ids["page-deadline"])
	writeTestSQL(t, s.db, "INSERT INTO applications (job_id,target_id,channel,status,created_at,updated_at) VALUES (?,1,'manual','closed',0,0)", ids["closed-application"])
	writeTestSQL(t, s.db, "UPDATE jobs SET greeted_at=? WHERE id IN (?,?,?,?)", now.UnixMilli(), ids["closed"], ids["offline"], ids["error"], ids["archived-greeting"])
	writeTestSQL(t, s.db, "UPDATE jobs SET status='archived' WHERE id=?", ids["archived-greeting"])
	must(t, s.StarJob(ctx, ids["starred"]))
	*now = now.AddDate(0, 0, 31)
	must(t, s.Touch(ctx, ids["offline"]))
	must(t, s.Touch(ctx, ids["error"]))
	// 明确覆盖 30 天边界和打开详情时界面调用的 Touch。
	writeTestSQL(t, s.db, "UPDATE jobs SET touched_at=? WHERE id=?", now.AddDate(0, 0, -30).UnixMilli(), ids["boundary"])
	must(t, s.Touch(ctx, ids["touched"]))
	must(t, s.dailyCheck(ctx, tasks.Task{ID: 17}))
	for _, test := range []struct {
		key, status, check string
		probes             int
	}{
		{"deadline", "expired", "deadline", 0},
		{"page-deadline", "expired", "deadline", 1},
		{"closed", "expired", "closed", 1},
		{"offline", "open", "unreachable", 1},
		{"error", "open", "", 1},
		{"stale", "archived", "", 0},
		{"starred", "open", "ok", 1},
		{"applied", "open", "ok", 1},
		{"touched", "open", "", 0},
		{"boundary", "open", "", 0},
		{"archived-greeting", "archived", "", 0},
		{"closed-application", "archived", "", 0},
	} {
		var status string
		var check sql.NullString
		var at sql.NullInt64
		readTestSQL(t, s.db, "SELECT status,check_state,checked_at FROM jobs WHERE id=?", []any{ids[test.key]}, &status, &check, &at)
		if status != test.status || check.String != test.check || calls[test.key] != test.probes ||
			at.Valid != (test.check != "") || at.Valid && at.Int64 != now.UnixMilli() {
			t.Fatalf("%s：%s %s %v，查了 %d 次", test.key, status, check.String, at, calls[test.key])
		}
	}
	must(t, s.dailyCheck(ctx, tasks.Task{ID: 17}))
	if calls["starred"] != 1 || calls["offline"] != 1 {
		t.Fatalf("同日重复检查：%v", calls)
	}
	state["offline"] = CheckOK
	result, err := s.CheckBeforeApply(ctx, ids["offline"])
	must(t, err)
	if result != CheckOK || calls["offline"] != 2 {
		t.Fatalf("投递前没有同步检查：%s, %v", result, calls)
	}
	must(t, s.StarJob(ctx, ids["applied"]))
	*now = now.AddDate(0, 0, 1)
	must(t, s.dailyCheck(ctx, tasks.Task{ID: 18}))
	if calls["starred"] != 2 || calls["applied"] != 2 || calls["offline"] != 3 {
		t.Fatalf("次日检查：%v", calls)
	}
	applied, err := s.Get(ctx, ids["applied"])
	must(t, err)
	starred, err := s.StarredOpen(ctx, applied.CompanyID)
	must(t, err)
	if len(starred) != 1 || starred[0].ID != ids["starred"] {
		t.Fatal(starred)
	}
}

func TestSchedulesAndCollectNow(t *testing.T) {
	ctx, s, now := testService(t, nil)
	must(t, s.EnsureSchedules(ctx))
	before, err := s.CollectSchedule(ctx)
	must(t, err)
	if before.Time != "08:00" || before.Enabled {
		t.Fatal(before)
	}
	id, err := s.CollectNow(ctx)
	must(t, err)
	task, err := s.db.TaskByID(ctx, id)
	must(t, err)
	if task.Kind != CollectTask || task.Params != `{"manual":true}` || task.ScheduleID.Valid {
		t.Fatal(task)
	}
	must(t, s.SetCollectTime(ctx, "10:15"))
	must(t, s.SetCollectSchedule(ctx, CollectScheduleInput{Time: "10:15", Enabled: true}))
	must(t, s.EnsureSchedules(ctx))
	enabled, err := s.CollectSchedule(ctx)
	must(t, err)
	if !enabled.Enabled {
		t.Fatal("重启后定时被关闭")
	}
	must(t, s.SetCollectSchedule(ctx, CollectScheduleInput{Time: "10:15", Enabled: false}))
	must(t, s.EnsureSchedules(ctx))
	after, err := s.CollectSchedule(ctx)
	must(t, err)
	if after.ID != before.ID || after.Time != "10:15" || after.Enabled {
		t.Fatal(after)
	}
	if err := s.SetCollectTime(ctx, "24:00"); err == nil {
		t.Fatal("接受了无效时间")
	}
	must(t, s.queue.Tick(ctx))
	must(t, s.queue.Tick(ctx))
	var count int
	var due int64
	readTestSQL(t, s.db, "SELECT count(*) FROM schedules WHERE task_kind IN ('jobs.collect','jobs.check')", nil, &count)
	if count != 2 {
		t.Fatal(count)
	}
	*now = now.Add(2 * time.Hour)
	must(t, s.queue.Tick(ctx))
	readTestSQL(t, s.db, "SELECT count(*) FROM tasks WHERE kind='jobs.collect' AND schedule_id IS NOT NULL", nil, &count)
	if count != 0 {
		t.Fatal("关闭的采集定时被排入队列")
	}
	readTestSQL(t, s.db, "SELECT count(*), min(next_run_at) FROM tasks WHERE kind='jobs.check'  AND schedule_id IS NOT NULL", nil, &count, &due)
	if count != 1 || due != now.Add(-2*time.Hour).UnixMilli() {
		t.Fatalf("检查规则触发 %d 次，时间 %d", count, due)
	}
}

func TestWatchCardMergesReasonsAndAcknowledges(t *testing.T) {
	ctx, s, now := testService(t, nil)
	old := samplePosting("old", "数据开发")
	old.Deadline = now.AddDate(0, 0, 2).UnixMilli()
	batch, err := s.Upsert(ctx, []Posting{old})
	must(t, err)
	first, err := s.Get(ctx, batch.Added[0])
	must(t, err)
	must(t, s.StarCompany(ctx, first.CompanyID))
	fresh, err := s.Upsert(ctx, []Posting{samplePosting("new", "后端开发")})
	must(t, err)
	task, err := s.queue.Enqueue(ctx, tasks.Spec{Kind: CheckTask})
	must(t, err)
	must(t, s.dailyCheck(ctx, task))
	must(t, s.dailyCheck(ctx, task))
	cards, err := s.proposals.ListPending(ctx)
	must(t, err)
	if len(cards) != 1 || cards[0].Kind != WatchCard || len(cards[0].Items) != 2 {
		t.Fatal(cards)
	}
	for _, item := range cards[0].Items {
		var payload WatchPayload
		must(t, json.Unmarshal(item.Payload, &payload))
		want := map[string]int64{"new": fresh.Added[0], "deadline": first.ID}[payload.Reason]
		if want == 0 || !slices.Equal(payload.JobIDs, []int64{want}) || payload.CompanyID != first.CompanyID {
			t.Fatal(payload)
		}
	}
	cardsID := cards[0].ID
	done, err := s.proposals.Approve(ctx, cardsID, proposals.Approval{UpdatedAt: cards[0].UpdatedAt})
	must(t, err)
	if done.Status != "done" || done.Items[0].Result == nil || done.Items[0].Result.Message != "已知悉" {
		t.Fatal(done)
	}
	must(t, s.dailyCheck(ctx, task))
	closed, err := s.proposals.Get(ctx, cardsID)
	must(t, err)
	if closed.Status != "done" {
		t.Fatal(closed)
	}
	more, err := s.Upsert(ctx, []Posting{samplePosting("more", "测试开发")})
	must(t, err)
	cards, err = s.proposals.ListPending(ctx)
	must(t, err)
	if len(cards) != 1 || cards[0].ID != cardsID {
		t.Fatal(cards)
	}
	var payload WatchPayload
	must(t, json.Unmarshal(cards[0].Items[0].Payload, &payload))
	if !slices.Equal(payload.JobIDs, []int64{fresh.Added[0], more.Added[0]}) {
		t.Fatal(payload)
	}

	*now = now.AddDate(0, 0, 1)
	must(t, s.dailyCheck(ctx, task))
	var count int
	readTestSQL(t, s.db, "SELECT count(*) FROM proposals WHERE kind='jobs.watch'", nil, &count)
	if count != 2 {
		t.Fatal(count)
	}
	must(t, s.UnstarCompany(ctx, first.CompanyID))
	companies, err := s.Companies(ctx)
	must(t, err)
	if len(companies) != 1 || companies[0].StarredAt != nil {
		t.Fatal(companies)
	}
}

func TestManualWithoutLink(t *testing.T) {
	ctx, s, _ := testService(t, nil)
	p := Posting{Title: "测试开发", Company: "示例有限公司"}
	a, err := s.AddManual(ctx, p)
	must(t, err)
	b, err := s.AddManual(ctx, p)
	must(t, err)
	var row sqlitegen.Job
	must(t, s.db.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		row, err = sqlitegen.New(tx).JobsByID(ctx, a)
		return err
	}))
	if a == b || row.ExternalID == "" || row.Platform != "manual" || row.Source != "manual" {
		t.Fatal(a, b, row)
	}
}

func TestSummaryAddsMissingSalaryRawToStoredDetail(t *testing.T) {
	ctx, s, _ := testService(t, nil)
	p := samplePosting("fixture-job", "后端开发")
	p.Platform, p.Fields = PlatformBOSS, &JDFields{Degree: "本科"}
	first, err := s.Upsert(ctx, []Posting{p})
	must(t, err)
	p.Detail, p.JD, p.Fields = Summary, "", &JDFields{SalaryRaw: " \uE032K\n"}
	_, err = s.Upsert(ctx, []Posting{p})
	must(t, err)
	var raw, degree, detail string
	readTestSQL(t, s.db, `SELECT json_extract(page_fields,'$.salary_raw'), json_extract(page_fields,'$.degree'), detail
		FROM jobs WHERE id=?`, []any{first.Added[0]}, &raw, &degree, &detail)
	if raw != p.Fields.SalaryRaw || degree != "本科" || detail != string(Full) {
		t.Fatalf("原文 %q，学历 %s，详情 %s", raw, degree, detail)
	}
	p.Detail, p.Fields = Full, &JDFields{Degree: degree}
	for _, tc := range []struct {
		salary  *Range
		wantRaw string
	}{{nil, raw}, {&Range{Min: 15, Max: 25}, ""}} {
		p.Fields.Salary = tc.salary
		_, err := s.Upsert(ctx, []Posting{p})
		must(t, err)
		var stored string
		readTestSQL(t, s.db, `SELECT coalesce(json_extract(page_fields,'$.salary_raw'),'') FROM jobs WHERE id=?`, []any{first.Added[0]}, &stored)
		if stored != tc.wantRaw {
			t.Fatalf("重读后原文 %q，期望 %q", stored, tc.wantRaw)
		}
	}
}

func TestPageFieldsKeepParsedJDOnUnchangedCollection(t *testing.T) {
	ctx, s, _ := testService(t, nil)
	p := samplePosting("page", "后端开发")
	p.Fields = &JDFields{Degree: "本科", Skills: []string{"Go"}}
	batch, err := s.Upsert(ctx, []Posting{p})
	must(t, err)
	id := batch.Added[0]
	var pageFields, parsed sql.NullString
	readTestSQL(t, s.db, "SELECT page_fields, jd_fields FROM jobs WHERE id=?", []any{id}, &pageFields, &parsed)
	if !pageFields.Valid || parsed.Valid {
		t.Fatalf("页面字段 %v，解析字段 %v", pageFields, parsed)
	}

	// 字段顺序不同，JSON 值相同。解析结果由 R 写回。
	const originalPage = `{ "skills": ["Go"], "degree": "本科" }`
	const originalParsed = `{"degree":"本科","skills":["Go","SQL"]}`
	writeTestSQL(t, s.db, "UPDATE jobs SET page_fields = ?, jd_fields = ? WHERE id = ?", originalPage, originalParsed, id)
	for range 2 {
		batch, err = s.Upsert(ctx, []Posting{p})
		must(t, err)
		if !slices.Equal(batch.Unchanged, []int64{id}) || len(batch.Updated) != 0 {
			t.Fatal(batch)
		}
	}
	var ranks int
	readTestSQL(t, s.db, "SELECT count(*) FROM tasks WHERE kind='rank.score'", nil, &ranks)
	if ranks != 1 {
		t.Fatalf("同页重复排了 %d 个打分任务", ranks)
	}
	view, err := s.Get(ctx, id)
	must(t, err)
	if view.JDFields == nil || !slices.Equal(view.JDFields.Skills, []string{"Go", "SQL"}) {
		t.Fatal(view.JDFields)
	}

	for _, diff := range []struct {
		name        string
		change      func(*Posting)
		wantCleared bool
	}{
		{"标题更新", func(p *Posting) { p.Title += "工程师" }, false},
		{"正文更新", func(p *Posting) { p.JD += "，需掌握数据库" }, true},
		{"页面字段更新", func(p *Posting) { p.Fields = &JDFields{Degree: "硕士"} }, true},
		{"页面字段清空", func(p *Posting) { p.Fields = nil }, true},
	} {
		t.Run(diff.name, func(t *testing.T) {
			diff.change(&p)
			writeTestSQL(t, s.db, "UPDATE jobs SET jd_fields = ? WHERE id = ?", originalParsed, id)
			batch, err := s.Upsert(ctx, []Posting{p})
			must(t, err)
			if !slices.Equal(batch.Updated, []int64{id}) {
				t.Fatal(batch)
			}
			readTestSQL(t, s.db, "SELECT page_fields, jd_fields FROM jobs WHERE id=?", []any{id}, &pageFields, &parsed)
			if parsed.Valid == diff.wantCleared || pageFields.Valid != (p.Fields != nil) {
				t.Fatalf("页面字段 %v，解析字段 %v", pageFields, parsed)
			}
		})
	}
	readTestSQL(t, s.db, "SELECT count(*) FROM tasks WHERE kind='rank.score'", nil, &ranks)
	if ranks != 5 {
		t.Fatalf("确认状态有变化后打分 %d 次", ranks)
	}
}

func TestListSalarySurvivesDetailRefresh(t *testing.T) {
	ctx, s, _ := testService(t, nil)
	p := samplePosting("salary-font", "示例岗位")
	p.Platform, p.Fields = PlatformBOSS, &JDFields{Degree: "本科"}
	batch, err := s.Upsert(ctx, []Posting{p})
	must(t, err)
	font := "kanzhun-Regular"
	const raw = "\uE032\uE036K"
	for _, tc := range []struct {
		detail Detail
		fields *JDFields
		font   *string
		want   float64
	}{
		{Summary, &JDFields{SalaryRaw: raw, Salary: &Range{Min: 15, Max: 15}}, &font, 15},
		{Full, &JDFields{Degree: "本科", Salary: &Range{Min: 20, Max: 20}}, nil, 20},
		{Summary, &JDFields{SalaryRaw: raw, Salary: &Range{Min: 15, Max: 15}}, &font, 20},
	} {
		p.Detail, p.Fields, p.SalaryFont = tc.detail, tc.fields, tc.font
		_, err := s.Upsert(ctx, []Posting{p})
		must(t, err)
		var amount float64
		var gotRaw, gotFont, degree string
		readTestSQL(t, s.db, `SELECT json_extract(page_fields,'$.salary.min'),json_extract(page_fields,'$.salary_raw'),
            json_extract(page_fields,'$.salary_font'),json_extract(page_fields,'$.degree') FROM jobs WHERE id=?`, []any{batch.Added[0]}, &amount, &gotRaw, &gotFont, &degree)
		if amount != tc.want || gotRaw != raw || gotFont != font || degree != "本科" {
			t.Fatal(amount, gotRaw, gotFont, degree)
		}
	}
}
