package host

import (
	"slices"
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

func TestRemoveSite(t *testing.T) {
	a, b, c := Site{ID: "jobs:a"}, Site{ID: "jobs:b"}, Site{ID: "jobs:c"}
	for _, tc := range []struct {
		name, active, remove, wantActive string
		wantSites                        []Site
		wantErr                          bool
	}{
		{"关闭当前项", c.ID, c.ID, b.ID, []Site{a, b}, false},
		{"关闭第一个网申站点", a.ID, a.ID, bossSite.ID, []Site{b, c}, false},
		{"关闭后台项", c.ID, b.ID, c.ID, []Site{a, c}, false},
		{"空白页关闭后台项", "", b.ID, "", []Site{a, c}, false},
		{"固定的 BOSS", bossSite.ID, bossSite.ID, bossSite.ID, []Site{a, b, c}, true},
		{"固定的常规浏览", normalSite.ID, normalSite.ID, normalSite.ID, []Site{a, b, c}, true},
		{"条目不存在", b.ID, "jobs:missing", b.ID, []Site{a, b, c}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := &Host{sites: []Site{a, b, c}, active: tc.active, tabs: map[string]*tab{
				bossSite.ID: {}, a.ID: {}, b.ID: {}, c.ID: {}, normalSite.ID: {},
			}}
			previousTab := h.tabs[tc.wantActive]
			err := h.removeSite(tc.remove)
			if (err != nil) != tc.wantErr || h.active != tc.wantActive || !slices.Equal(h.sites, tc.wantSites) {
				t.Fatalf("关闭后 active=%q, sites=%v, err=%v", h.active, h.sites, err)
			}
			if h.tabs[h.active] != previousTab || (!tc.wantErr && h.tabs[tc.remove] != nil) {
				t.Fatal("关闭后保留的标签页不符")
			}
		})
	}
}

func TestRemoveSiteKeepsCurrentIfPreviousCannotOpen(t *testing.T) {
	current := Site{ID: "jobs:a"}
	h := &Host{sites: []Site{current}, active: current.ID, tabs: map[string]*tab{current.ID: {}}}
	// BOSS 还没有标签页，也没有初始化会话，无法新开。
	if err := h.removeSite(current.ID); err == nil || h.active != current.ID ||
		!slices.Equal(h.sites, []Site{current}) || h.tabs[current.ID] == nil {
		t.Fatalf("无法切换时 active=%q, sites=%v, err=%v", h.active, h.sites, err)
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

// BRW-17（12-01）：按「区域宽 ÷ 1280」等比缩小，最小 0.5、最大 1；量出来放不下的页面再按实际宽度缩小。
func TestFitZoom(t *testing.T) {
	for _, tc := range []struct{ slot, measured, want float64 }{
		{0, 0, 1}, {1400, 0, 1}, {1280, 0, 1}, {1130, 0, 0.88}, {900, 0, 0.7}, {600, 0, 0.5}, {400, 0, 0.5},
		{1130, 1240, 0.88}, // 1240 宽的页面在基准缩放下已经放得下
		{1130, 1600, 0.7},  // 更宽的页面按实际宽度缩
		{1400, 1600, 0.87}, // 区域比 1280 宽，但页面更宽，照样缩
		{700, 3000, 0.5},   // 不小于 0.5
	} {
		if got := tabZoom(tc.slot, tc.measured); got != tc.want {
			t.Errorf("区域 %v、页面 %v：得到 %v，期望 %v", tc.slot, tc.measured, got, tc.want)
		}
	}
}
