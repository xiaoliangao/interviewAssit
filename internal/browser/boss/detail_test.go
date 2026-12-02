package boss

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"cv/internal/browser"
	"cv/internal/jobs"
	"cv/internal/store"
	"cv/pagescripts"
)

type detailTestPage struct {
	browser.Page
	address   string
	data      view
	nextCards func() []card
}

func (p detailTestPage) URL() string                                     { return p.address }
func (p detailTestPage) Platform() string                                { return jobs.PlatformBOSS }
func (p detailTestPage) WaitIdle(context.Context, time.Duration) error   { return nil }
func (p detailTestPage) Frames(context.Context) ([]browser.Frame, error) { return nil, nil }
func (p detailTestPage) Eval(_ context.Context, _ browser.FrameRef, script string, _ any) (json.RawMessage, error) {
	switch script {
	case pagescripts.Script("page/collect-boss").Body:
		if p.nextCards != nil {
			p.data.Cards = p.nextCards()
		}
		return json.Marshal(p.data)
	case pagescripts.Script("page/collect-scroll").Body:
		return json.Marshal(map[string]bool{"can_scroll": p.nextCards != nil})
	case pagescripts.Script("page/detect").Body:
		return json.RawMessage(`{"kind":"","detail":""}`), nil
	case pagescripts.Script("page/structure").Body:
		return json.RawMessage(`{"counts":[1,1,1],"outline":[{"tag":"div","class":"job-detail-box","role":"","count":1,"depth":1}]}`), nil
	default:
		return nil, errors.New("未预期的页面脚本")
	}
}

func TestSearchStopsOpeningIncompleteDetails(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	var logs bytes.Buffer
	var opened []string
	const body = "夹具页面文字，只用于核对完整的职位描述不会出现在诊断日志里。"
	const raw = "\uE032K"
	open := func(_ context.Context, _ browser.SessionKind, address string, _ bool) (browser.Page, func(), error) {
		p := detailTestPage{address: address}
		v := &p.data
		v.Cards, v.Detail.Tags, v.FontFiles = []card{}, []string{}, []string{}
		_, id := jobURL(address, false)
		if id == "" {
			v.State.ListRoot = true
			u, _ := url.Parse(address)
			ids := map[string][]string{"一": {"company", "ok", "jd", "third"}, "二": {"fourth", "unopened"}, "三": {"later"}}
			for _, id := range ids[u.Query().Get("query")] {
				v.Cards = append(v.Cards, card{Href: "https://www.zhipin.com/job_detail/" + id + ".html", Title: "岗位", Company: "公司", Tags: []string{}})
			}
		} else {
			opened = append(opened, id)
			p.address += "?private=query-marker"
			v.State.DetailRoot = true
			v.Detail.Title, v.Detail.JD = "岗位", body
			switch id {
			case "ok":
				v.Detail.Company = "公司"
			case "jd":
				v.Detail.Company, v.Detail.JD = "公司", ""
				v.Detail.Salary, v.Detail.SalaryRaw = raw, raw
			}
		}
		return p, func() {}, nil
	}
	client := New(Deps{DB: db, Log: slog.New(slog.NewJSONHandler(&logs, nil)), Open: open, Gate: readGate{},
		Pause: func(context.Context, time.Duration) error { return nil }})
	run := client.NewSearchRun()
	rows, err := run.Search(ctx, []Query{{Keyword: "一"}, {Keyword: "二"}, {Keyword: "三"}}, nil, nil)
	if !errors.Is(err, ErrDetailsStopped) || len(rows) != 7 {
		t.Fatalf("岗位 %d，错误 %v", len(rows), err)
	}
	for _, row := range rows {
		if (row.Detail == jobs.Full) != (row.ExternalID == "ok") || row.ExternalID == "jd" && row.Fields.SalaryRaw != raw {
			t.Fatalf("岗位详情或薪资原文丢失：%+v", row)
		}
	}
	if !slices.Equal(opened, []string{"company", "ok", "jd", "third", "fourth"}) {
		t.Fatal(opened)
	}
	if strings.Contains(logs.String(), body) || strings.Contains(logs.String(), "query-marker") {
		t.Fatal("日志含页面文字或查询串")
	}
	var missingIDs []string
	stopped := 0
	d := json.NewDecoder(&logs)
	for d.More() {
		var row struct {
			Message string `json:"msg"`
			Level   string `json:"level"`
			ID      string `json:"external_id"`
			Missing string `json:"missing"`
			Length  int    `json:"jd_length"`
			Reason  string `json:"jd_reason"`
			Path    string `json:"path"`
			Outline string `json:"outline"`
		}
		if err := d.Decode(&row); err != nil {
			t.Fatal(err)
		}
		switch row.Message {
		case ErrDetailsStopped.Error():
			if row.Level != "WARN" {
				t.Fatal(row)
			}
			stopped++
		case "BOSS 详情未读全":
			wantOutline := len(missingIDs) < 2
			if (row.Outline == "div.job-detail-box x1") != wantOutline || !wantOutline && row.Outline != "" ||
				row.Level != "WARN" || row.Path != fmt.Sprintf("/job_detail/%s.html", row.ID) {
				t.Fatal(row)
			}
			if row.ID == "jd" {
				if row.Missing != "jd" || row.Length != 0 || row.Reason != "正文为空" {
					t.Fatal(row)
				}
			} else if row.Missing != "company" || row.Length != len([]rune(body)) || row.Reason != "" {
				t.Fatal(row)
			}
			missingIDs = append(missingIDs, row.ID)
		}
	}
	if !slices.Equal(missingIDs, []string{"company", "jd", "third", "fourth"}) || stopped != 1 {
		t.Fatal(missingIDs, stopped)
	}
}

const fixtureJobURL = "https://www.zhipin.com/job_detail/"
const fixtureJD = "负责示例服务的开发和维护，与团队一起完成代码评审及测试。"

func fullTestPage(address string) detailTestPage {
	p := detailTestPage{address: address}
	p.data.Cards, p.data.Detail.Tags, p.data.FontFiles = []card{}, []string{}, []string{}
	p.data.State.DetailRoot = true
	p.data.Detail.Title, p.data.Detail.Company, p.data.Detail.JD = "示例岗位", "示例公司", fixtureJD
	return p
}

func TestListBudgetAcrossQueries(t *testing.T) {
	for _, tc := range []struct {
		name                    string
		limit, used, queryCount int
		repeat                  bool
		listPages               int
		ids                     []string
	}{
		{"旧页数不占岗位预算", 7, 70, 1, false, 3, []string{"a1", "a2", "a3"}},
		{"每查询三屏且共用十屏", 14, 0, 4, false, 10, []string{"a1", "a2", "a3", "b1", "b2", "b3", "c1", "c2", "c3", "d1"}},
		{"无新编号停止滚动", 50, 0, 4, true, 8, []string{"a1", "b1", "c1", "d1"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			db, err := store.Open(ctx, t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			open := func(_ context.Context, _ browser.SessionKind, address string, _ bool) (browser.Page, func(), error) {
				p := fullTestPage(address)
				if _, id := jobURL(address, false); id == "" {
					p.data.State = signals{ListRoot: true}
					u, _ := url.Parse(address)
					screen := 1
					p.nextCards = func() []card {
						id := fmt.Sprintf("%s%d", u.Query().Get("query"), screen)
						if !tc.repeat {
							screen++
						}
						return []card{{Href: fixtureJobURL + id + ".html", Title: "示例岗位", Company: "示例公司", Tags: []string{}}}
					}
				}
				return p, func() {}, nil
			}
			c := New(Deps{DB: db, Open: open, Gate: readGate{}, Pause: func(context.Context, time.Duration) error { return nil }})
			if err := c.SetDailyJobs(ctx, tc.limit); err != nil {
				t.Fatal(err)
			}
			if err := db.WriteSetting(ctx, usageSetting, DailyBudget{Day: c.now().Format(time.DateOnly), Pages: tc.used}); err != nil {
				t.Fatal(err)
			}
			run := c.NewSearchRun()
			rows, err := run.Search(ctx, []Query{{Keyword: "a"}, {Keyword: "b"}, {Keyword: "c"}, {Keyword: "d"}}[:tc.queryCount], nil, nil)
			var ids []string
			for _, row := range rows {
				ids = append(ids, row.ExternalID)
			}
			if err != nil || !slices.Equal(ids, tc.ids) || run.ListPages != tc.listPages || run.DetailFull != len(tc.ids) {
				t.Fatalf("列表 %d 页，完整详情 %d，编号 %v，错误 %v", run.ListPages, run.DetailFull, ids, err)
			}
		})
	}
}

// 给任务入口测试复用同一份浏览器夹具，记录实际打开的详情编号。
func CollectTestDeps(db *store.DB, opened *[]string, extraIDs ...string) Deps {
	open := func(_ context.Context, _ browser.SessionKind, address string, _ bool) (browser.Page, func(), error) {
		p := fullTestPage(address)
		if _, id := jobURL(address, false); id != "" {
			*opened = append(*opened, id)
			p.data.Detail.Salary = "15-25K"
		} else {
			p.data.State = signals{ListRoot: true}
			for _, id := range append([]string{"known", "summary", "new"}, extraIDs...) {
				p.data.Cards = append(p.data.Cards, card{Href: fixtureJobURL + id + ".html", Title: "示例岗位", Company: "示例公司", Tags: []string{}})
			}
		}
		return p, func() {}, nil
	}
	return Deps{DB: db, Open: open, Gate: readGate{}, Pause: func(context.Context, time.Duration) error { return nil }}
}
