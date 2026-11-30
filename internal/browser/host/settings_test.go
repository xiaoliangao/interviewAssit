package host

import (
	"testing"

	"cv/internal/browser"
)

func TestAddressInput(t *testing.T) {
	for _, tc := range []struct {
		input, want string
		isURL       bool
	}{
		{"example.com/jobs", "https://example.com/jobs", true},
		{"localhost:8080/jobs", "https://localhost:8080/jobs", true},
		{"//example.com/jobs", "https://example.com/jobs", true},
		{"https://example.com/招聘", "https://example.com/招聘", true},
		{"http://example.com", "http://example.com", true},
		{"javascript:alert(1)", "javascript:alert(1)", true},
		{"北京 Go 开发", "", false},
		{"example.com 招聘", "", false},
	} {
		got, isURL := addressInput(tc.input)
		if got != tc.want || isURL != tc.isURL {
			t.Errorf("addressInput(%q) = %q, %t", tc.input, got, isURL)
		}
	}
}

func TestSiteGrouping(t *testing.T) {
	h := New(Deps{})
	for _, address := range []string{"https://a.mokahr.com/jobs", "https://b.mokahr.com/jobs", "https://jobs.example.com/"} {
		site, err := siteFor(browser.SessionJobs, address)
		if err != nil {
			t.Fatal(err)
		}
		if err := h.remember(site); err != nil {
			t.Fatal(err)
		}
	}
	if len(h.sites) != 2 || h.sites[0].ID != "jobs:example.com" ||
		h.sites[1].ID != "jobs:moka" || h.sites[1].URL != "https://b.mokahr.com/jobs" {
		t.Fatal("站点应按平台去重并遵循最近使用顺序")
	}
}

func TestMask(t *testing.T) {
	for _, tc := range []struct{ field, value, want string }{
		{"name", "姓名", "•••"},
		{"phone", "+86 138 0000 0000", "138 **** 0000"},
		{"phone", "1234", "••••"},
		{"email", "name@example.com", "****@example.com"},
		{"email", "不是邮箱", "••••"},
		{"school", "测试大学", "测试大学"},
		{"wechat", "username", "••••••••"},
		{"unknown_field", "值", "•"},
	} {
		if got := mask(tc.field, tc.value); got != tc.want {
			t.Errorf("%s 的打码结果不符", tc.field)
		}
	}
}

func TestCopyFieldOrder(t *testing.T) {
	got := groupAndOrder(map[string]string{
		"edu[0].major": "专业", "profile.email": "name@example.com", "edu[0].school": "学校",
		"profile.name": "姓名", "edu[1].school": "学校二", "profile.phone": "138 0000 0000",
	})
	want := []string{"个人信息/profile.name", "个人信息/profile.phone", "个人信息/profile.email",
		"教育/edu[0].school", "教育/edu[0].major", "教育 2/edu[1].school"}
	if len(got) != len(want) {
		t.Fatalf("字段数 %d", len(got))
	}
	for i := range want {
		if got[i].Group+"/"+got[i].Key != want[i] {
			t.Fatalf("第 %d 个是 %s/%s", i, got[i].Group, got[i].Key)
		}
	}
}

func TestFitZoom(t *testing.T) {
	for _, tc := range []struct{ width, want float64 }{
		{0, 1}, {1200, 1}, {1080, 1}, {936, 0.87}, {810, 0.75}, {628, 0.6}, {400, 0.6},
	} {
		if got := fitZoom(tc.width); got != tc.want {
			t.Errorf("宽 %v：得到 %v，期望 %v", tc.width, got, tc.want)
		}
	}
}
