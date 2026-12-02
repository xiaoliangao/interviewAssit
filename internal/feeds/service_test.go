package feeds

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"cv/internal/applications"
	"cv/internal/browser/collect"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/llm/redact"
	"cv/internal/profile"
	"cv/internal/progress"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/tasks"
	"cv/internal/web"
)

// 监测和同意卡片都只应使用本地服务；模型任务由另一个队列消费者执行。
type offline struct{}

func (offline) Call(context.Context, llmcall.Request) (llmcall.Result, error) {
	panic("监测不应调用模型")
}

func (offline) Session(context.Context, redact.Scope) (*redact.Session, error) {
	panic("监测不应读取模型会话")
}

func newFixture(t *testing.T) *Service {
	t.Helper()
	db, err := store.Open(t.Context(), t.TempDir())
	must(t, err)
	t.Cleanup(func() { _ = db.Close() })
	file, err := secrets.Open(db.Layout.Root)
	must(t, err)
	w, err := web.New(web.Deps{DB: db, Secrets: file, Caller: offline{}, Options: web.Options{TestMode: true}})
	must(t, err)
	now := func() time.Time { return time.Date(2026, 12, 2, 12, 0, 0, 0, time.Local) }
	q := tasks.New(db, tasks.Options{Now: now})
	cards := proposals.New(proposals.Deps{DB: db, Queue: q, Now: now})
	s := New(Deps{DB: db, Web: w, Now: now, Queue: q, Cards: cards,
		Collect: collect.New(collect.Deps{DB: db, Now: now}), Agenda: progress.New(progress.Deps{DB: db, Now: now}),
		Applications: applications.New(applications.Deps{DB: db, Queue: q, Proposals: cards, Now: now, Caller: offline{}}),
		Criteria:     func(context.Context) (Criteria, error) { return Criteria{JobType: profile.Campus}, nil },
	})
	must(t, s.Register(t.Context(), true))
	return s
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func fixtureSources(t *testing.T, s *Service) []Source {
	t.Helper()
	ss, err := s.Sources(t.Context())
	must(t, err)
	return ss
}

func TestCampusCheckAndDecision(t *testing.T) {
	s := newFixture(t)
	var version, downloads atomic.Int32
	version.Store(1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		etag := fmt.Sprintf(`"v%d"`, version.Load())
		if r.Header.Get("If-None-Match") == etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		downloads.Add(1)
		w.Header().Set("ETag", etag)
		position, extra := "开发", ""
		if version.Load() == 2 {
			position, extra = "研发", `<item><guid>E</guid><c:company>示例戊</c:company><c:job_type>春招</c:job_type></item>`
		}
		fmt.Fprintf(w, `<rss version="2.0" xmlns:c="https://campus-feed.invalid/ns/1"><channel><title>校招信息</title>
<item><guid isPermaLink="false">A</guid><title>示例甲 · 开发</title><link>https://example.com/a</link><pubDate>Tue, 01 Dec 2026 00:00:00 GMT</pubDate>
<c:company>示例甲</c:company><c:position>%s</c:position><c:job_type>秋招,春招</c:job_type><c:update_date>2026-11-30</c:update_date>
<c:degree>本科起</c:degree><c:cohort>27届</c:cohort><c:ownership>民企</c:ownership><c:industry>软件</c:industry><c:location>杭州</c:location><c:location>上海</c:location>
<c:deadline>2027-01-02</c:deadline><c:deadline_raw>以网申系统为准</c:deadline_raw><c:apply_url>https://jobs.example.com/a</c:apply_url>
<c:email>name@example.com</c:email><c:announcement_url>https://mp.weixin.qq.com/example</c:announcement_url><c:notes>轮岗培养</c:notes><c:source>manual</c:source></item>
<item><guid>B</guid><c:company>示例乙</c:company><c:job_type>秋招</c:job_type><c:update_date>2026-11-30</c:update_date><c:deadline_raw>招满即止</c:deadline_raw><c:apply_url>https://mp.weixin.qq.com/article</c:apply_url></item>
<item><guid>C</guid><c:company>示例丙</c:company><c:job_type>秋招</c:job_type><c:update_date>2026-11-30</c:update_date></item>
<item><guid>D</guid><c:company>示例丁</c:company><c:job_type>秋招</c:job_type><c:update_date>2026-11-29</c:update_date></item>%s</channel></rss>`, position, extra)
	}))
	defer server.Close()
	ctx := t.Context()
	s.deps.Criteria = func(context.Context) (Criteria, error) {
		return Criteria{JobType: profile.Campus, Degree: 2, Graduation: 2027, Cities: []string{"上海"}}, nil
	}
	source, err := s.AddSource(ctx, server.URL)
	must(t, err)
	if source.Name != "校招信息" || source.Kind != "rss" {
		t.Fatal(source)
	}
	check := func() {
		t.Helper()
		must(t, s.check(ctx, tasks.Task{ID: 19}))
		if got := fixtureSources(t, s)[0].LastError; got != "" {
			t.Fatal(got)
		}
	}
	check()
	getPage := func(f Filter) Page { t.Helper(); p, err := s.Posts(ctx, f); must(t, err); return p }
	newRows := getPage(Filter{State: "new"})
	if len(newRows.Items) != 3 || len(getPage(Filter{State: "seen"}).Items) != 1 {
		t.Fatalf("首次状态不符：%+v", newRows)
	}
	filtered := getPage(Filter{Keyword: "开发", JobType: "春招", Cohort: "27届", Degree: "本科起", Ownership: "民企", Industry: "软件", Location: "上海", OnlyRelevant: true})
	if len(filtered.Items) != 1 || len(getPage(Filter{Location: "杭州"}).Items) != 1 || len(getPage(Filter{Location: "北京"}).Items) != 0 {
		t.Fatalf("筛选结果：%+v", filtered)
	}
	firstPost := filtered.Items[0]
	if firstPost.ExternalID != "A" || firstPost.Company != "示例甲" || firstPost.Position != "开发" || firstPost.Location != "杭州、上海" ||
		firstPost.Source == nil || *firstPost.Source != "manual" || firstPost.Email != "name@example.com" || firstPost.Notes != "轮岗培养" ||
		firstPost.UpdateDate != "2026-11-30" || firstPost.PublishedAt == 0 || firstPost.Link != "https://example.com/a" ||
		firstPost.ApplyURL != "https://jobs.example.com/a" || firstPost.AnnouncementURL != "https://mp.weixin.qq.com/example" {
		t.Fatal(firstPost)
	}
	if firstPost.Deadline != "2027-01-02" || firstPost.DeadlineRaw != "以网申系统为准" {
		t.Fatalf("新下载记录的截止日期为 %q，原文 %q", firstPost.Deadline, firstPost.DeadlineRaw)
	}
	check()
	cards, err := s.deps.Cards.ListPending(ctx)
	must(t, err)
	if downloads.Load() != 1 || len(cards) != 1 || len(cards[0].Items) != 3 {
		t.Fatalf("下载 %d，卡片 %+v", downloads.Load(), cards)
	}
	card := cards[0]
	no := false
	approval := proposals.Approval{UpdatedAt: card.UpdatedAt}
	for i, item := range card.Items {
		if strings.Contains(item.Summary, "丙") {
			approval.Edits = []proposals.ItemEdit{{Index: i, Checked: &no}}
		}
	}
	decided, err := s.deps.Cards.Approve(ctx, card.ID, approval)
	must(t, err)
	if decided.Status != "done" || len(getPage(Filter{State: "handled"}).Items) != 2 || len(getPage(Filter{State: "seen"}).Items) != 2 {
		t.Fatalf("确认结果：%+v", decided)
	}
	must(t, s.Handle(ctx, firstPost.ID, Actions{Site: true, Agenda: true, Rules: true}))
	sites, err := s.deps.Collect.Sites(ctx)
	must(t, err)
	var custom []collect.Site
	for _, site := range sites {
		if site.Source == "custom" {
			custom = append(custom, site)
		}
	}
	if len(custom) != 1 || custom[0].Name != "示例甲" {
		t.Fatalf("官网清单：%+v", custom)
	}
	must(t, s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var count, allDay, remind, tasksN int
		var title string
		err := tx.QueryRow("SELECT count(*),title,all_day,remind_before_s FROM agenda_items").Scan(&count, &title, &allDay, &remind)
		if err != nil {
			return err
		}
		err = tx.QueryRow("SELECT count(*) FROM tasks WHERE kind=? AND json_extract(params,'$.source_url')=?", applications.CompanyRulesTask, "https://mp.weixin.qq.com/example").Scan(&tasksN)
		if count != 1 || title != "示例甲 网申截止" || allDay != 1 || remind != 86400 || tasksN != 1 {
			t.Errorf("日程 %d %s %d %d，提取任务 %d", count, title, allDay, remind, tasksN)
		}
		return err
	}))
	version.Store(2)
	check()
	after, err := s.Post(ctx, firstPost.ID)
	must(t, err)
	if after.FirstSeenAt != firstPost.FirstSeenAt || after.ChangedAt <= firstPost.ChangedAt || after.ContentHash == firstPost.ContentHash || after.State != "handled" || downloads.Load() != 2 {
		t.Fatal(after)
	}
	added := getPage(Filter{State: "new"})
	if len(added.Items) != 1 || added.Items[0].ExternalID != "E" {
		t.Fatal(added)
	}
	must(t, s.Dismiss(ctx, added.Items[0].ID))
	if len(getPage(Filter{}).Items) != 4 || len(getPage(Filter{State: "dismissed"}).Items) != 1 {
		t.Fatal("不考虑条目的筛选不符")
	}
}

func TestConditionalRSS(t *testing.T) {
	s := newFixture(t)
	ctx := t.Context()
	var conditional atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("If-None-Match") == `"test"` && r.Header.Get("If-Modified-Since") != "" {
			conditional.Add(1)
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", `"test"`)
		w.Header().Set("Last-Modified", "Tue, 01 Dec 2026 00:00:00 GMT")
		fmt.Fprint(w, `<rss version="2.0" xmlns:campus="https://example.com/other"><channel><title>示例订阅</title><item><title>校招</title><guid>A</guid><link>https://example.com/a</link><description>摘要</description><pubDate>Tue, 01 Dec 2026 00:00:00 GMT</pubDate><campus:company>同名字段</campus:company></item></channel></rss>`)
	}))
	defer server.Close()
	source, err := s.AddSource(ctx, server.URL)
	must(t, err)
	must(t, s.check(ctx, tasks.Task{ID: 12}))
	if conditional.Load() != 1 || fixtureSources(t, s)[0].LastError != "" {
		t.Fatal("条件请求失败")
	}
	page, err := s.Posts(ctx, Filter{SourceID: source.ID})
	must(t, err)
	if len(page.Items) != 1 {
		t.Fatal(page)
	}
	p := page.Items[0]
	if p.Title != "校招" || p.Link != "https://example.com/a" || p.Notes != "摘要" || p.Relevance != "unknown" || p.Company != "" || p.State != "new" || p.PublishedAt == 0 || p.Source != nil {
		t.Fatal(p)
	}
	cards, err := s.deps.Cards.ListPending(ctx)
	must(t, err)
	if len(cards) != 0 {
		t.Fatal(cards)
	}
	must(t, s.RemoveSource(ctx, source.ID))
	_, err = s.Post(ctx, p.ID)
	if !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("删除订阅后还有条目", err)
	}
}

func TestAtom(t *testing.T) {
	base, _ := url.Parse("https://jobs.example.com/feed")
	data, err := parseRSS([]byte(`<feed xmlns="http://www.w3.org/2005/Atom"><title>实习</title><entry><id>tag:example,2026:1</id><title>实习公告</title><link rel="self" href="/feed/1"/><link rel="alternate" href="/notice"/><summary>公告摘要</summary><published>2026-12-01T00:00:00+08:00</published></entry></feed>`), base)
	must(t, err)
	if len(data.entries) != 1 || data.entries[0].Link != "https://jobs.example.com/notice" || data.entries[0].ExternalID != "tag:example,2026:1" || data.entries[0].UpdateDate != "2026-12-01" || data.entries[0].Notes != "公告摘要" {
		t.Fatal(data)
	}
	if _, err := parseRSS([]byte("<html/>"), base); err == nil {
		t.Fatal("非订阅格式通过验证")
	}
}
