package feeds

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"cv/internal/profile"
	"cv/internal/secrets"
	"cv/internal/store"
)

func TestDeadlineDate(t *testing.T) {
	for _, tc := range []struct{ raw, want string }{
		{"2026-12-31", "2026-12-31"},
		{"2026/12/31", "2026-12-31"},
		{"2027/6/30", "2027-06-30"},
		{"2026/12/1", "2026-12-01"},
		{" 2026年12月4日 ", "2026-12-04"},
		{"2028年02月29日", "2028-02-29"},
		{"2026/2/30", ""},
		{"2027年2月29日", ""},
		{"2026/13/1", ""},
		{"2026/12/1 附注", ""},
		{"招满即止", ""}, {"尽快投递", ""}, {"详情见公告", ""}, {"", ""},
	} {
		t.Run(tc.raw, func(t *testing.T) {
			if got := deadlineDate(tc.raw); got != tc.want {
				t.Errorf("解析 %q 得到 %q，期望 %q", tc.raw, got, tc.want)
			}
		})
	}
}

func TestCheckNowRefreshesStoredCampusPosts(t *testing.T) {
	s := newFixture(t)
	ctx := t.Context()
	db := s.deps.DB
	sealer, err := secrets.NewSealer(make([]byte, 32))
	must(t, err)
	p := profile.New(profile.Deps{DB: db, Registry: db.Registry(sealer), Now: s.deps.Now})
	_, err = p.CreateTarget(ctx, "示例校招", profile.Campus)
	must(t, err)
	intern, err := p.CreateTarget(ctx, "示例实习", profile.Intern)
	must(t, err)
	s.deps.Criteria = func(ctx context.Context) (Criteria, error) { return ProfileCriteria(ctx, p) }
	var conditional atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("If-None-Match") == `"v1"` {
			conditional.Add(1)
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", `"v1"`)
		fmt.Fprint(w, `<rss version="2.0" xmlns:c="https://campus-feed.invalid/ns/1"><channel><title>校招信息</title>
<item><guid>future</guid><c:job_type>秋招</c:job_type><c:degree>本科起</c:degree><c:deadline_raw>2027/6/30</c:deadline_raw><c:update_date>2026-12-02</c:update_date></item>
<item><guid>past</guid><c:job_type>秋招</c:job_type><c:deadline_raw>2026年12月1日</c:deadline_raw></item>
<item><guid>plain</guid><title>普通公告</title></item></channel></rss>`)
	}))
	defer server.Close()
	_, err = s.AddSource(ctx, server.URL)
	must(t, err)
	page, err := s.Posts(ctx, Filter{})
	must(t, err)
	original := map[string]Post{}
	for _, row := range page.Items {
		original[row.ExternalID] = row
	}
	if len(original) != 3 || original["future"].Source == nil || original["plain"].Source != nil {
		t.Fatal(page)
	}
	must(t, db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, "UPDATE schedules SET enabled=0 WHERE task_kind=?", CheckTask)
		return nil, err
	}))
	var lastVersion int64
	for _, tc := range []struct {
		name string
		edit func() error
		want string
	}{
		{"登记缺少学历", nil, "unknown"},
		{"补填本科学历", func() error { return p.PutRegistry(ctx, "edu[0].degree", "本科") }, "yes"},
		{"切换实习方向", func() error { return p.SetCurrentTarget(ctx, intern.ID) }, "no"},
		{"重复检查", nil, "no"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.edit != nil {
				must(t, tc.edit())
			}
			id, err := s.CheckNow(ctx)
			must(t, err)
			ran, err := s.deps.Queue.RunOne(ctx)
			must(t, err)
			task, err := db.TaskByID(ctx, id)
			must(t, err)
			if !ran || task.State != "done" {
				t.Fatalf("立即检查任务状态 %s", task.State)
			}
			future, err := s.Post(ctx, original["future"].ID)
			must(t, err)
			past, err := s.Post(ctx, original["past"].ID)
			must(t, err)
			if future.Deadline != "2027-06-30" || future.Relevance != tc.want || future.State != "new" ||
				past.Deadline != "2026-12-01" || past.Relevance != "no" || past.Reason != "网申截止日已过。" || past.State != "seen" {
				t.Fatalf("截止日与相关性：%+v / %+v", future, past)
			}
			plain, err := s.Post(ctx, original["plain"].ID)
			must(t, err)
			if plain.Relevance != "unknown" || plain.UpdatedAt != original["plain"].UpdatedAt {
				t.Fatal(plain)
			}
			for _, post := range []Post{future, past} {
				old := original[post.ExternalID]
				if post.FirstSeenAt != old.FirstSeenAt || post.ChangedAt != old.ChangedAt || post.ContentHash != hash(post.Entry) {
					t.Fatalf("本地补算更改了来源时间或哈希不一致：%+v", post)
				}
			}
			if lastVersion > 0 && (future.UpdatedAt > lastVersion) != (tc.edit != nil) {
				t.Fatalf("条目版本 %d → %d", lastVersion, future.UpdatedAt)
			}
			lastVersion = future.UpdatedAt
		})
	}
	if conditional.Load() != 4 {
		t.Fatalf("条件请求 %d 次", conditional.Load())
	}
}
