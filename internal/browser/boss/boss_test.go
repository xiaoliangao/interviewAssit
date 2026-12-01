package boss

import (
	"database/sql"
	"net/url"
	"reflect"
	"testing"
	"time"

	"cv/internal/profile"
)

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

func TestDailyUsage(t *testing.T) {
	if got, err := dailyPages("", sql.ErrNoRows); got != 10 || err != nil {
		t.Fatalf("默认限制：%d %v", got, err)
	}
	zone := time.FixedZone("Local", -6*60*60)
	now := time.Date(2027, 3, 2, 23, 58, 0, 0, zone)
	var got usage
	for _, test := range []struct {
		clock        time.Time
		limit, pages int
		allowed      bool
	}{
		{now, 2, 1, true},
		{now.Add(time.Minute), 2, 2, true},
		{now.Add(time.Minute), 2, 2, false},
		{now.Add(2 * time.Minute), 2, 1, true},
		{now.Add(3 * time.Minute), 1, 1, false},
		{now.Add(24*time.Hour + 2*time.Minute), 0, 0, false},
	} {
		if allowed := got.reserve(test.clock, test.limit); allowed != test.allowed || got.Pages != test.pages {
			t.Errorf("%v 限制 %d：allowed=%t usage=%+v", test.clock, test.limit, allowed, got)
		}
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
