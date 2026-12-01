package recommend

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/llm"
	"cv/internal/memory"
	"cv/internal/memory/ability"
	"cv/internal/profile"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

func TestRecommendationScoring(t *testing.T) {
	grade := "D"
	for _, tc := range []struct {
		name string
		a, b map[string]float64
		want float64
	}{
		{"加权交集", map[string]float64{"sql": 2, "go": 1}, map[string]float64{"sql": 1, "java": 2}, 0.2},
		{"空集", map[string]float64{}, map[string]float64{}, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got, _ := skillOverlap(tc.a, tc.b); got != tc.want {
				t.Fatalf("重合度 = %f，期望 %f", got, tc.want)
			}
		})
	}
	if score := recommendationScore(.6, .5, marketScore{eligible: make([]*posting, 3), known: 4, hard: 1}); score < 56.32 || score > 56.34 {
		t.Fatalf("设计样例得分 = %f", score)
	}
	for _, tc := range []struct {
		name     string
		signal   ability.SkillSignal
		disabled []string
		want     float64
	}{
		{"档位优先", ability.SkillSignal{Grade: &grade, VerifiedCode: true, ConfirmedClaim: true}, nil, .4},
		{"核对源码优先", ability.SkillSignal{VerifiedCode: true, ConfirmedClaim: true}, nil, .6},
		{"已确认要点", ability.SkillSignal{ConfirmedClaim: true}, nil, .4},
		{"停用", ability.SkillSignal{Grade: &grade, VerifiedCode: true}, []string{"sql"}, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			source := targetInput{Signals: map[string]ability.SkillSignal{"sql": tc.signal}, Disabled: tc.disabled}
			if got, _, _ := scoreEvidence(source, map[string]float64{"sql": 2}); got != tc.want {
				t.Fatalf("证据分 = %f，期望 %f", got, tc.want)
			}
		})
	}
}

func TestRecommendationCandidatesAndPrefill(t *testing.T) {
	ctx := t.Context()
	db, profiles, now := testDatabase(t)
	target, err := profiles.CreateTarget(ctx, "后端开发", profile.Intern, map[string]any{
		"cities": []string{"上海"}, "daily_pay": map[string]any{"min": 200, "max": 300},
		"start_date": "2027-01-01", "intern_months": 4, "days_per_week": 5, "industries": []string{"游戏"},
	})
	check(t, err)
	_, err = profiles.CreateTarget(ctx, "基础设施", profile.Intern)
	check(t, err)
	_, err = profiles.CreateTarget(ctx, "数据工程", profile.Campus)
	check(t, err)
	s, err := New(Deps{DB: db, Now: now})
	check(t, err)

	first, err := s.Get(ctx, 0)
	check(t, err)
	if first.State != "ready" || first.SourceTargetID != target.ID || len(first.Items) != 3 {
		t.Fatalf("方向候选状态错误：%+v", first)
	}
	for _, item := range first.Items {
		if item.JobType != profile.Intern || !areNeighbors("backend", item.Key) || item.Key == "infrastructure" {
			t.Fatalf("同类型、邻接或排重错误：%+v", item)
		}
		if item.Prefill.Name != item.Name || item.Prefill.JobType != profile.Intern || len(item.Prefill.Prefs) != 5 ||
			item.Prefill.Prefs["start_date"] != "2027-01-01" {
			t.Fatalf("预填错误：%+v", item.Prefill)
		}
	}
	if _, found := findItem(first, "data-engineering"); !found {
		t.Fatal("异类同方向被排除")
	}
	second, err := s.Get(ctx, target.ID)
	check(t, err)
	before, err := json.Marshal(first)
	check(t, err)
	after, err := json.Marshal(second)
	check(t, err)
	if string(before) != string(after) {
		t.Fatalf("相同输入得到不同结果：%s / %s", before, after)
	}
}

func TestRecommendationMarketAndLiveReferences(t *testing.T) {
	ctx := t.Context()
	db, profiles, now := testDatabase(t)
	_, err := profiles.CreateTarget(ctx, "后端", profile.Intern, map[string]any{"cities": []string{"上海"}})
	check(t, err)
	at := now().UnixMilli()
	writeFixture(t, db, `INSERT INTO experiences (id,kind,title,created_at,updated_at) VALUES (1,'project','样例项目',0,0)`)
	writeFixture(t, db, `INSERT INTO claims (id,code,experience_id,text,status,created_at,updated_at)
		VALUES (1,'E07',1,'核对 SQL 查询','confirmed',0,0)`)
	for _, row := range []struct {
		id, company      int64
		key, city, state string
		kind             any
		fetched          int64
		deadline         any
	}{
		{1, 1, "重复", "上海", "open", "intern", at, nil},
		{2, 1, "重复", "上海", "open", "intern", at, nil},
		{3, 2, "未知条件", "", "open", "intern", at - 1, nil},
		{4, 2, "冲突", "北京", "open", "intern", at, nil},
		{5, 2, "未知类型", "上海", "open", nil, at, nil},
		{6, 2, "超过截止", "上海", "open", "intern", at, at},
		{7, 2, "归档", "上海", "archived", "intern", at, nil},
		{8, 2, "过窗口", "上海", "open", "intern", now().AddDate(0, 0, -91).UnixMilli(), nil},
		{9, 2, "社招", "上海", "open", "social", at, nil},
	} {
		insertJob(t, db, row.id, row.company, "基础架构", row.key, row.city, row.kind, row.state, row.fetched, row.deadline, `{"skills":["SQL"]}`)
	}
	s, err := New(Deps{DB: db, Now: now})
	check(t, err)
	fresh, err := s.Get(ctx, 0)
	check(t, err)
	item, found := findItem(fresh, "infrastructure")
	want := []Reference{{"claim", 1, "E07"}, {"job", 2, "基础架构"}, {"job", 3, "基础架构"}}
	if !found || !slices.Equal(item.Refs, want) || !containsReason(item, "收录 2 个") || !containsReason(item, "1 个岗位有明确") {
		t.Fatalf("岗位量、硬冲突或引用错误：%+v", item)
	}
	writeFixture(t, db, `DELETE FROM claims WHERE id = 1`)
	writeFixture(t, db, `DELETE FROM jobs WHERE id IN (1,2)`)
	current, err := s.Get(ctx, 0)
	check(t, err)
	item, found = findItem(current, "infrastructure")
	if !found || !slices.Equal(item.Refs, []Reference{{"job", 3, "基础架构"}}) ||
		current.Fingerprint == fresh.Fingerprint || containsReason(item, "E07") {
		t.Fatalf("仍使用已删除的来源：%+v", item)
	}
	writeFixture(t, db, `DELETE FROM jobs WHERE id = 3`)
	current, err = s.Get(ctx, 0)
	check(t, err)
	if _, found := findItem(current, "infrastructure"); found {
		t.Fatal("已知类型岗位均有硬冲突的候选仍出现")
	}
}

func TestRecommendationColdStart(t *testing.T) {
	ctx := t.Context()
	db, profiles, now := testDatabase(t)
	queue := newTestQueue(db, now)
	var modelCalls int
	caller := fakeCaller(func(context.Context, llmcall.Request) (llmcall.Result, error) {
		modelCalls++
		return llmcall.Result{}, errors.New("无模型")
	})
	s, err := New(Deps{DB: db, Queue: queue, Caller: caller, Now: now})
	check(t, err)
	empty, err := s.Get(ctx, 0)
	check(t, err)
	if empty.State != "no_target" {
		t.Fatal(empty)
	}
	target, err := profiles.CreateTarget(ctx, "后端", profile.Intern)
	check(t, err)
	fresh, err := s.Get(ctx, target.ID)
	check(t, err)
	if fresh.State != "ready" || !containsReason(fresh.Items[0], "未收录可投递") ||
		!containsReason(fresh.Items[0], "尚无个人证据") {
		t.Fatal(fresh)
	}
	custom, err := profiles.CreateTarget(ctx, "定制歌唱", profile.Campus)
	check(t, err)
	unrelated, err := s.Get(ctx, custom.ID)
	check(t, err)
	if unrelated.State != "empty" || len(unrelated.Items) != 0 {
		t.Fatal(unrelated)
	}
	ran, err := queue.RunOne(ctx)
	check(t, err)
	if ran || modelCalls != 0 {
		t.Fatal("冷启动发出了模型请求")
	}
}

func TestRecommendationConcurrentReadsWithSkillSignals(t *testing.T) {
	db, profiles, now := testDatabase(t)
	_, err := profiles.CreateTarget(t.Context(), "后端", profile.Intern)
	check(t, err)

	const readers = 8
	var arrived atomic.Int32
	ready := make(chan struct{})
	abilities := abilityReaderFunc(func(ctx context.Context, targetID int64) (map[string]ability.SkillSignal, error) {
		if arrived.Add(1) == readers {
			close(ready)
		}
		select {
		case <-ready:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		err := db.ReadTx(ctx, func(tx *sql.Tx) error {
			_, err := sqlitegen.New(tx).ProfileTarget(ctx, targetID)
			return err
		})
		return nil, err
	})
	s, err := New(Deps{DB: db, Abilities: abilities, Now: now})
	check(t, err)
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	var wg sync.WaitGroup
	for range readers {
		wg.Go(func() {
			view, err := s.Get(ctx, 0)
			if err != nil || view.State != "ready" {
				t.Errorf("并发读取能力信号失败：%s %v", view.State, err)
			}
		})
	}
	wg.Wait()
}

func TestRecommendationModelScopeAndRecovery(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	db, profiles, now := testDatabase(t)
	queue := newTestQueue(db, now)
	target, err := profiles.CreateTarget(ctx, "后端", profile.Intern, map[string]any{"company_note": "用户填写的目标原文"})
	check(t, err)
	alternate, err := profiles.CreateTarget(ctx, "基础架构", profile.Intern)
	check(t, err)
	_, err = profiles.CreateTarget(ctx, "整段自定义方向名", profile.Social)
	check(t, err)
	sealer, err := secrets.NewSealer(make([]byte, 32))
	check(t, err)
	registry := db.Registry(sealer)
	for key, value := range map[string]string{"name": "金丝雀甲", "phone": "199 0000 0001", "email": "canary@example.invalid"} {
		check(t, registry.Put(ctx, key, value, "test"))
	}
	for i, title := range []string{"检索数据服务 金丝雀甲", "索引数据服务 199 0000 0001", "交互数据服务 canary@example.invalid"} {
		insertJob(t, db, int64(i+1), int64(i%2+1), title, title, "", "intern", "open", now().UnixMilli(), nil, `{"skills":["Java","SQL","Kafka"]}`)
	}
	calls := 0
	var acceptedRef string
	var mutate bool
	caller := fakeCaller(func(ctx context.Context, req llmcall.Request) (llmcall.Result, error) {
		calls++
		body := req.Call.Messages[0].Parts[0].Text
		for _, private := range []string{
			"金丝雀甲", "199 0000 0001", "19900000001", "canary", "example.invalid", "用户填写的目标原文", "整段自定义方向名",
		} {
			if strings.Contains(body, private) {
				t.Errorf("模型请求含私有值 %q", private)
			}
		}
		if req.Call.Task != llm.TaskTargetRecommend || !req.Call.NoRetry || !req.Background ||
			len(req.Call.OutputSchema) == 0 || len(req.Call.Tools) != 0 || req.Call.AboutYou != "" {
			t.Error("模型请求不符合任务约定")
		}
		var batch struct {
			Groups []modelGroup
		}
		if err := json.Unmarshal([]byte(body), &batch); err != nil || len(batch.Groups) != 1 ||
			len(batch.Groups[0].Titles) != 1 || batch.Groups[0].Titles[0].Title != "数据服务" {
			t.Errorf("分组标签错误：%s", body)
			return llmcall.Result{}, errors.New("分组标签错误")
		}
		acceptedRef = batch.Groups[0].Titles[0].Ref
		if mutate {
			if err := profiles.UpdateTarget(ctx, target.ID, profile.TargetEdit{Prefs: map[string]any{"cities": []string{"北京"}}}); err != nil {
				t.Error(err)
				return llmcall.Result{}, err
			}
		}
		raw := fmt.Sprintf(`{"candidates":[{"cluster_id":"G1","name_ref":"T999"},{"cluster_id":"G2","name_ref":%q},{"cluster_id":"G1","name_ref":%q}]}`,
			acceptedRef, acceptedRef)
		return llmcall.Result{JSON: json.RawMessage(raw)}, nil
	})
	signals := abilityReaderFunc(func(ctx context.Context, id int64) (map[string]ability.SkillSignal, error) {
		err := db.ReadTx(ctx, func(tx *sql.Tx) error {
			_, err := sqlitegen.New(tx).ProfileTarget(ctx, id)
			return err
		})
		grade := "B"
		return map[string]ability.SkillSignal{"sql": {Grade: &grade}}, err
	})
	s, err := New(Deps{DB: db, Queue: queue, Caller: caller, Abilities: signals, Now: now})
	check(t, err)

	rule, err := s.Read(ctx, target.ID)
	check(t, err)
	if rule.State != "ready" {
		t.Fatalf("只读入口排队或丢失了本机结果：%+v", rule)
	}
	ran, err := queue.RunOne(ctx)
	check(t, err)
	if ran {
		t.Fatal("只读入口创建了任务")
	}

	var wg sync.WaitGroup
	for _, id := range slices.Concat(slices.Repeat([]int64{target.ID}, 6), slices.Repeat([]int64{alternate.ID}, 6)) {
		wg.Go(func() {
			view, err := s.Get(ctx, id)
			if err != nil || view.State != "refreshing" || len(view.Items) == 0 {
				t.Errorf("并行读取未立即返回规则结果：%s %d %v", view.State, len(view.Items), err)
			}
		})
	}
	wg.Wait()
	ran, err = queue.RunOne(ctx)
	check(t, err)
	if !ran || calls != 1 {
		t.Fatalf("并发后执行任务 = %t，模型调用 = %d", ran, calls)
	}
	cached := testCache(t, db)
	if !slices.Equal(cached.Selections, []labelSelection{{"G1", acceptedRef}}) {
		t.Fatalf("批外标签未丢弃：%+v", cached)
	}
	after, err := s.Get(ctx, target.ID)
	check(t, err)
	if after.State != "ready" || after.Fingerprint != rule.Fingerprint {
		t.Fatal(after)
	}
	ran, err = queue.RunOne(ctx)
	check(t, err)
	if ran {
		t.Fatal("同输入同天再次排队")
	}

	check(t, profiles.UpdateTarget(ctx, target.ID, profile.TargetEdit{Prefs: map[string]any{"cities": []string{"上海"}}}))
	changed, err := s.Get(ctx, target.ID)
	check(t, err)
	if changed.Fingerprint == after.Fingerprint || changed.State != "refreshing" {
		t.Fatal("输入变化未重新计算")
	}
	mutate = true
	ran, err = queue.RunOne(ctx)
	check(t, err)
	if !ran || calls != 2 || testCache(t, db).TaskID != cached.TaskID {
		t.Fatal("过时任务覆盖了缓存")
	}

	next, err := s.Get(ctx, target.ID)
	check(t, err)
	if next.State != "refreshing" {
		t.Fatal("更新后的快照没有排队")
	}
	writeFixture(t, db, `UPDATE tasks SET state='running', lease_until=?, params=json_set(params,'$.started',json('true'))
		WHERE kind=? AND state='queued'`, now().UnixMilli()-1, TaskKind)
	ran, err = queue.RunOne(ctx)
	check(t, err)
	if !ran || calls != 2 || testCache(t, db).TaskID != cached.TaskID {
		t.Fatal("租约恢复时重发了可能已经送达的请求")
	}
}

func TestRecommendationFailedRefreshUsesYesterday(t *testing.T) {
	ctx := t.Context()
	db, profiles, baseClock := testDatabase(t)
	now := baseClock()
	clock := func() time.Time { return now }
	queue := newTestQueue(db, clock)
	target, err := profiles.CreateTarget(ctx, "后端", profile.Intern)
	check(t, err)
	for i, title := range []string{"检索数据服务", "索引数据服务", "交互数据服务"} {
		insertJob(t, db, int64(i+1), int64(i%2+1), title, title, "", "intern", "open", now.UnixMilli(), nil, `{"skills":["Java","SQL","Kafka"]}`)
	}
	calls := 0
	caller := fakeCaller(func(context.Context, llmcall.Request) (llmcall.Result, error) {
		calls++
		if calls > 1 {
			return llmcall.Result{}, errors.New("测试失败")
		}
		return llmcall.Result{JSON: json.RawMessage(`{"candidates":[{"cluster_id":"G1","name_ref":"T1"}]}`)}, nil
	})
	s, err := New(Deps{DB: db, Queue: queue, Caller: caller, Now: clock})
	check(t, err)
	_, err = s.Get(ctx, 0)
	check(t, err)
	ran, err := queue.RunOne(ctx)
	check(t, err)
	if !ran {
		t.Fatal("未排当天任务")
	}
	yesterday, err := s.Get(ctx, target.ID)
	check(t, err)
	if _, found := findItem(yesterday, "title:数据服务"); !found {
		t.Fatalf("模型标签未参与本机重算：%+v", yesterday)
	}
	now = now.AddDate(0, 0, 1)
	refreshing, err := s.Get(ctx, target.ID)
	check(t, err)
	if refreshing.State != "refreshing" || refreshing.Fingerprint == yesterday.Fingerprint {
		t.Fatal(refreshing)
	}
	ran, err = queue.RunOne(ctx)
	check(t, err)
	if !ran || calls != 2 {
		t.Fatal("下一本地日期没有尝试刷新")
	}
	fallback, err := s.Get(ctx, target.ID)
	check(t, err)
	if _, found := findItem(fallback, "title:数据服务"); !found || fallback.State != "ready" {
		t.Fatalf("失败后未恢复昨日的同指纹缓存：%+v", fallback)
	}
	ran, err = queue.RunOne(ctx)
	check(t, err)
	if ran || calls != 2 {
		t.Fatal("当天失败后重复发出模型请求")
	}
}

func TestRecommendationPreferences(t *testing.T) {
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	expired := now.Add(-time.Second)
	facts := memoryReaderFunc(func(_ context.Context, attr memory.Attr, _ int64) ([]memory.Memory, error) {
		if attr != memory.PrefCity {
			return nil, nil
		}
		return []memory.Memory{
			{ID: 1, Uses: []memory.Use{memory.UseRank}, Status: memory.Active, Condition: "仅实习", Content: "优先上海"},
			{ID: 2, Uses: []memory.Use{memory.UseRank}, Status: memory.Active, Condition: "仅校招", Content: "北京"},
			{ID: 3, Uses: []memory.Use{memory.UseAssistant}, Status: memory.Active, Content: "深圳"},
			{ID: 4, Uses: []memory.Use{memory.UseRank}, Status: memory.Active, TargetID: 8, Content: "杭州"},
			{ID: 5, Uses: []memory.Use{memory.UseRank}, Status: memory.Active, ValidTo: &expired, Content: "武汉"},
		}, nil
	})
	s := &Service{deps: Deps{Memory: facts}}
	source := targetInput{ID: 1, JobType: profile.Intern}
	var err error
	source.memories, err = s.preferences(t.Context(), source, now)
	check(t, err)
	prefs, _ := effectiveTarget(source)
	if len(source.memories) != 1 || !slices.Equal(prefs["cities"].([]string), []string{"上海"}) || len(prefillPrefs(source)) != 0 {
		t.Fatal(source.memories, prefs)
	}
	source.Prefs = map[string]any{"cities": []any{"成都"}}
	prefs, _ = effectiveTarget(source)
	if !slices.Equal(targetStrings(prefs["cities"]), []string{"成都"}) {
		t.Fatal(prefs)
	}
}

func TestCreateTargetFromRecommendationIsAtomic(t *testing.T) {
	ctx := t.Context()
	db, profiles, _ := testDatabase(t)
	if _, err := profiles.CreateTarget(ctx, "后端", profile.Intern, map[string]any{"salary": "错"}); err == nil {
		t.Fatal("非法字段未被拒绝")
	}
	var wg sync.WaitGroup
	errs := make(chan error, 2)
	for range 2 {
		wg.Go(func() {
			_, err := profiles.CreateTarget(ctx, "后端", profile.Intern, map[string]any{"cities": []string{"上海"}})
			errs <- err
		})
	}
	wg.Wait()
	close(errs)
	success := 0
	for err := range errs {
		if err == nil {
			success++
		}
	}
	var targets, masters int
	var owner int64
	var saved string
	check(t, db.ReadTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM targets),
			(SELECT count(*) FROM resume_versions WHERE kind='master'), (SELECT target_id FROM resume_versions LIMIT 1)`).
			Scan(&targets, &masters, &owner); err != nil {
			return err
		}
		var err error
		saved, err = sqlitegen.New(tx).GetSetting(ctx, "profile.current_target")
		return err
	}))
	loaded, err := profiles.Targets(ctx)
	check(t, err)
	if success != 1 || targets != 1 || masters != 1 || len(loaded) != 1 || owner != loaded[0].ID || saved != fmt.Sprint(owner) ||
		!slices.Equal(targetStrings(loaded[0].Prefs["cities"]), []string{"上海"}) {
		t.Fatalf("保存结果错误：成功 %d，方向 %d，母版 %d，当前 %s，列表 %+v", success, targets, masters, saved, loaded)
	}
}

type fakeCaller func(context.Context, llmcall.Request) (llmcall.Result, error)

func (f fakeCaller) Call(ctx context.Context, req llmcall.Request) (llmcall.Result, error) {
	return f(ctx, req)
}

type abilityReaderFunc func(context.Context, int64) (map[string]ability.SkillSignal, error)

func (f abilityReaderFunc) SkillSignals(ctx context.Context, targetID int64) (map[string]ability.SkillSignal, error) {
	return f(ctx, targetID)
}

type memoryReaderFunc func(context.Context, memory.Attr, int64) ([]memory.Memory, error)

func (f memoryReaderFunc) Existing(ctx context.Context, attr memory.Attr, target int64) ([]memory.Memory, error) {
	return f(ctx, attr, target)
}

func testDatabase(t *testing.T) (*store.DB, *profile.Service, func() time.Time) {
	t.Helper()
	db, err := store.Open(t.Context(), t.TempDir())
	check(t, err)
	t.Cleanup(func() { _ = db.Close() })
	clock := func() time.Time { return time.Date(2026, 12, 1, 12, 0, 0, 0, time.FixedZone("App", 8*3600)) }
	return db, profile.New(profile.Deps{DB: db, Now: clock}), clock
}

func newTestQueue(db *store.DB, now func() time.Time) *tasks.Queue {
	return tasks.New(db, tasks.Options{Now: now, Probe: func(context.Context) bool { return true }})
}

func insertJob(t *testing.T, db *store.DB, id, company int64, title, key, city string, kind any, status string, fetched int64, deadline any, fields string) {
	t.Helper()
	writeFixture(t, db, `INSERT OR IGNORE INTO companies (id,name,updated_at) VALUES (?, ?, 0)`, company, fmt.Sprintf("样例公司 %d", company))
	writeFixture(t, db, `INSERT INTO jobs (id,company_id,platform,external_id,title,city,job_type,status,dedupe_key,
		fetched_at,created_at,updated_at,deadline,jd_fields,category)
		VALUES (?,?,'manual',?,?,?,?,?,?,?,0,0,?,?,'数据')`, id, company, fmt.Sprint(id), title, city, kind, status, key, fetched, deadline, fields)
}

func writeFixture(t *testing.T, db *store.DB, statement string, args ...any) {
	t.Helper()
	check(t, db.Write(t.Context(), func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(t.Context(), statement, args...)
		return nil, err
	}))
}

func testCache(t *testing.T, db *store.DB) cachedBatch {
	t.Helper()
	var cache cachedBatch
	check(t, db.ReadTx(t.Context(), func(tx *sql.Tx) error {
		var err error
		cache, err = readCache(t.Context(), sqlitegen.New(tx))
		return err
	}))
	return cache
}

func findItem(result Result, key string) (Item, bool) {
	for _, item := range result.Items {
		if item.Key == key {
			return item, true
		}
	}
	return Item{}, false
}

func containsReason(item Item, fragment string) bool {
	return slices.ContainsFunc(item.Reasons, func(reason string) bool { return strings.Contains(reason, fragment) })
}

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
