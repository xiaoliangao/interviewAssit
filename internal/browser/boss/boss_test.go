package boss

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/url"
	"reflect"
	"testing"

	"cv/internal/jobs"
	"cv/internal/profile"
)

func TestSalaryCodepoints(t *testing.T) {
	for _, tc := range []struct{ raw, want string }{
		{"15-25K", "1 5 - 2 5 K"},
		{"\uE032\uE036-\uE033\uE036K", "U+E032 U+E036 - U+E033 U+E036 K"},
		{"", ""},
	} {
		if got := salaryCodepoints(tc.raw); got != tc.want {
			t.Errorf("%q: got %q, want %q", tc.raw, got, tc.want)
		}
	}
}

func TestSalaryDiagnostics(t *testing.T) {
	const raw = "\uE032\uE036-\uE033\uE036K"
	for _, tc := range []struct {
		salary  string
		raw     string
		wantRaw string
		logs    int
	}{
		{"15-25K", "15-25K", "", 0},
		{raw, raw, raw, 1},
		{"", "", "", 0},
	} {
		var buf bytes.Buffer
		fonts := []string{"https://example.test/pay.woff2?v=1"}
		d := salaryDiagnostics{log: slog.New(slog.NewJSONHandler(&buf, nil)), fontFiles: fonts}
		for range 10 {
			fields := d.fields(t.Context(), "fixture-job", card{Salary: tc.salary, SalaryRaw: tc.raw, SalaryFont: "FixtureSalary"})
			if fields.SalaryRaw != tc.wantRaw || tc.salary == "15-25K" && (fields.Salary == nil || *fields.Salary != (jobs.Range{Min: 15, Max: 25})) {
				t.Fatalf("薪资 %q，页面字段 %+v", tc.salary, fields)
			}
		}
		decoder := json.NewDecoder(&buf)
		count := 0
		for decoder.More() {
			var row struct {
				Level   string   `json:"level"`
				Message string   `json:"msg"`
				ID      string   `json:"external_id"`
				Raw     string   `json:"salary_raw"`
				Font    string   `json:"salary_font"`
				Files   []string `json:"font_files"`
			}
			if err := decoder.Decode(&row); err != nil {
				t.Fatal(err)
			}
			if row.Message != "薪资未识别" || row.Level != "INFO" || row.ID != "fixture-job" ||
				row.Font != "FixtureSalary" || row.Raw != salaryCodepoints(tc.wantRaw) ||
				(count == 0 && !reflect.DeepEqual(row.Files, fonts)) || (count > 0 && row.Files != nil) {
				t.Fatalf("日志字段 %+v", row)
			}
			count++
		}
		if count != tc.logs {
			t.Fatalf("薪资 %q：记了 %d 条，期望 %d 条", tc.salary, count, tc.logs)
		}
	}
}

func TestLoginStates(t *testing.T) {
	for _, test := range []struct {
		name, address, mode string
		signal              signals
		want                LoginState
		kind                string
	}{
		{"可用", "https://www.zhipin.com/web/geek/jobs", "list", signals{ListRoot: true}, Available, ""},
		{"可用详情", "https://www.zhipin.com/job_detail/123.html", "detail", signals{DetailRoot: true}, Available, ""},
		{"登录入口", "https://www.zhipin.com/web/geek/jobs", "list", signals{Login: true, Empty: true, Body: "发送验证码"}, LoggedOut, ""},
		{"登录跳转", "https://www.zhipin.com/web/user/", "list", signals{}, LoggedOut, ""},
		{"验证跳转", "https://www.zhipin.com/web/passport/zp/security.html", "list", signals{}, Restricted, "captcha"},
		{"正常卡片上出现滑块", "https://www.zhipin.com/web/geek/jobs", "list", signals{ListRoot: true, Notice: "请拖动滑块"}, Restricted, "slider"},
		{"没有结果", "https://www.zhipin.com/web/geek/jobs", "list", signals{Empty: true}, Empty, ""},
		{"结构改变", "https://www.zhipin.com/web/geek/jobs", "list", signals{}, Unexpected, ""},
	} {
		t.Run(test.name, func(t *testing.T) {
			state, err := classify(test.address, test.signal, test.mode)
			if state != test.want || (err == nil) != (test.kind == "") || err != nil && err.Kind != test.kind {
				t.Fatalf("state=%s blocked=%+v", state, err)
			}
		})
	}
}

func TestDefaultQueries(t *testing.T) {
	for _, test := range []struct {
		kind                profile.JobType
		jobType, experience string
	}{
		{profile.Intern, "1902", ""},
		{profile.Campus, "1901", "102"},
		{profile.Social, "1901", ""},
	} {
		t.Run(string(test.kind), func(t *testing.T) {
			queries := DefaultQueries(profile.Target{
				Name: "平台研发", JobType: test.kind,
				Prefs: map[string]any{"cities": []any{"杭州市", "北京", "北京", "不存在的城市"}},
			})
			want := []Query{{"平台研发", "杭州市", test.kind}, {"平台研发", "北京", test.kind}}
			if !reflect.DeepEqual(queries, want) {
				t.Fatalf("%+v", queries)
			}
			address, err := queries[0].searchURL("")
			if err != nil {
				t.Fatal(err)
			}
			u, err := url.Parse(address)
			if err != nil {
				t.Fatal(err)
			}
			params := u.Query()
			if params.Get("query") != "平台研发" || params.Get("city") != "101210100" ||
				params.Get("jobType") != test.jobType || params.Get("experience") != test.experience {
				t.Fatal(params)
			}
		})
	}
}
