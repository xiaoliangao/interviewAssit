package web

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"cv/internal/core/llmcall"
	"cv/internal/jobs"
	"cv/internal/llm"
	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/tasks"
	"cv/internal/web/websim"
)

type postingReaderFunc func(context.Context, string, int) ([]jobs.Posting, error)

func (fn postingReaderFunc) ReadPostings(ctx context.Context, url string, limit int) ([]jobs.Posting, error) {
	return fn(ctx, url, limit)
}

type scorerFunc func(context.Context, []int64, int64) error

func (fn scorerFunc) Score(ctx context.Context, ids []int64, target int64) error {
	return fn(ctx, ids, target)
}

func TestJobSearchEndToEnd(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/campus/announcement" {
			t.Errorf("不符合招聘条件的网页被读取：%s", r.URL.Path)
		}
		writeArticle(w, "示例科技校招公告", "示例科技招聘北京的后端开发工程师和移动开发工程师。后端岗位负责开发服务端接口。移动岗位负责维护客户端。")
	}))
	defer site.Close()
	hits, err := json.Marshal(map[string]any{"results": []SearchItem{
		{Title: "示例科技招聘官网", URL: site.URL + "/careers/backend"},
		{Title: "示例科技校招公告", URL: site.URL + "/campus/announcement"},
		{Title: "新闻", URL: site.URL + "/news"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	anyURL, deepURL, stop := websim.Start(websim.Config{
		AnyJSON: hits, AnyRequest: func(query string, limit int, _ string) {
			if query != "2027 届校招 北京" || limit != 5 {
				t.Errorf("搜索参数：%s，%d", query, limit)
			}
		},
	})
	defer stop()

	var queue *tasks.Queue
	var scoreCalls, postingCalls, modelCalls int
	var targetID int64
	s := setupWeb(t, func(d *Deps, caller *fakeCaller) {
		d.Options = Options{AnySearchURL: anyURL, DeepSeekURL: deepURL, TestMode: true}
		queue = tasks.New(d.DB, tasks.Options{Probe: func(context.Context) bool { return true }})
		d.Store = jobs.New(jobs.Deps{DB: d.DB, Queue: queue})
		profiles := profile.New(profile.Deps{DB: d.DB})
		target, err := profiles.CreateTarget(ctx, "后端", profile.Campus)
		if err != nil {
			t.Fatal(err)
		}
		targetID = target.ID
		d.CurrentTarget = profiles.CurrentTarget
		d.Postings = postingReaderFunc(func(_ context.Context, url string, limit int) ([]jobs.Posting, error) {
			postingCalls++
			if limit != 5 {
				t.Errorf("浏览器招聘页详情上限：%d", limit)
			}
			switch url {
			case site.URL + "/careers/backend":
				return []jobs.Posting{{Platform: jobs.PlatformOfficial, URL: url, Title: "平台研发", Company: "示例平台", Detail: jobs.Full}}, nil
			case site.URL + "/campus/announcement":
				return nil, jobs.ErrNotJobPage
			default:
				return nil, fmt.Errorf("非招聘结果被选入：%s", url)
			}
		})
		d.Scorer = scorerFunc(func(ctx context.Context, ids []int64, target int64) error {
			scoreCalls++
			if len(ids) != 3 || target != targetID {
				t.Errorf("同步打分参数：%v 方向 %d", ids, target)
			}
			return d.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
				for i, id := range ids {
					_, err := tx.ExecContext(ctx, `INSERT INTO job_scores(job_id,target_id,resume_score,target_score,detail,model,prompt_version,created_at)
						VALUES(?,?,?,?, '{}','fake','v1',1)`, id, target, 74+i*5, 75+i*5)
					if err != nil {
						return nil, err
					}
				}
				return []store.Change{{Table: "job_scores"}}, nil
			})
		})
		caller.reply = func(request llmcall.Request) (json.RawMessage, error) {
			modelCalls++
			if request.Call.Task != llm.TaskParseJob || len(request.Call.Tools) != 0 || len(request.Call.OutputSchema) == 0 ||
				!strings.Contains(request.Call.Messages[0].Parts[1].Text, "示例科技招聘北京") {
				t.Errorf("公告解析调用格式：%+v", request.Call)
			}
			return json.RawMessage(`{"postings":[
				{"company":"示例科技","title":"后端开发工程师","city":"北京","detail":"full","jd":"后端岗位负责开发服务端接口"},
				{"company":"示例科技","title":"移动开发工程师","city":"北京","detail":"full","jd":"移动岗位负责维护客户端"},
				{"company":"示例科技","title":"想象中的岗位","detail":"summary"}
			]}`), nil
		}
	})
	s.Register(queue)
	params := JobSearchInput{Query: "2027 届校招", Cities: []string{"北京"}, Limit: 5}
	first, err := s.JobSearch(ctx, params)
	if err != nil || first.Added != 3 || first.Duplicates != 0 || len(first.Steps) != 3 ||
		first.Steps[0].Count != 3 || first.Steps[1].Count != 2 || first.Steps[2].Count != 3 || len(first.Top) != 3 ||
		first.Top[0].Title != "移动开发工程师" || first.Top[0].ResumeScore == nil || *first.Top[0].ResumeScore != 84 ||
		first.Top[0].TargetScore == nil || *first.Top[0].TargetScore != 85 {
		t.Fatalf("首次联网搜岗位：%+v，%v", first, err)
	}
	second, err := s.JobSearch(ctx, params)
	if err != nil || second.Added != 0 || second.Duplicates != 3 || len(second.Top) != 0 ||
		scoreCalls != 1 || postingCalls != 4 || modelCalls != 2 {
		t.Fatalf("再次联网搜岗位：%+v，%v，打分 %d，浏览器 %d，模型 %d", second, err, scoreCalls, postingCalls, modelCalls)
	}
	queue.Register(jobs.RankTask, func(context.Context, tasks.Task) error { return nil })
	taskParams, err := json.Marshal(params)
	if err != nil {
		t.Fatal(err)
	}
	task, err := queue.Enqueue(ctx, tasks.Spec{Kind: JobSearchTask, Params: taskParams})
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if ran, err := queue.RunOne(ctx); err != nil || !ran {
			t.Fatalf("队列未执行：%t，%v", ran, err)
		}
	}
	finished, err := s.deps.DB.TaskByID(ctx, task.ID)
	if err != nil || finished.State != "done" || scoreCalls != 1 || postingCalls != 6 || modelCalls != 3 {
		t.Fatalf("联网后台任务：%+v，%v，打分 %d，浏览器 %d，模型 %d", finished, err, scoreCalls, postingCalls, modelCalls)
	}
	if count, _ := fetchUsage(t, s); count != 1 {
		t.Fatalf("公告缓存没有复用：读取 %d 次", count)
	}
	if err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var dedicatedUsage int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM usage WHERE kind='search' AND task_id=?", task.ID).Scan(&dedicatedUsage); err != nil || dedicatedUsage != 1 {
			t.Fatalf("后台任务搜索未记入同一任务：%d，%v", dedicatedUsage, err)
		}
		var all, webCount int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM jobs WHERE source = 'search'").Scan(&all); err != nil {
			return err
		}
		err := tx.QueryRowContext(ctx, "SELECT count(*) FROM jobs WHERE platform='web' AND source_ref = ?", site.URL+"/campus/announcement").Scan(&webCount)
		if err != nil || all != 3 || webCount != 2 {
			t.Fatalf("来源或公告去重：%d 个搜索结果，%d 个公告岗位，%v", all, webCount, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
