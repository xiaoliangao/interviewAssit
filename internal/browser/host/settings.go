package host

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net"
	"net/url"
	"slices"
	"strings"
	"unicode"

	"cv/internal/browser"
	"github.com/egoist/mygo"
)

const sitesKey = "browser.sites"
const engineKey = "browser.search_engine"
const maxSites = 20

type Site struct {
	ID       string              `json:"id"`
	Session  browser.SessionKind `json:"session"`
	Platform string              `json:"platform"`
	Title    string              `json:"title"`
	URL      string              `json:"url"`
	Fixed    bool                `json:"fixed"`
}

var bossSite = Site{ID: "boss", Session: browser.SessionBoss, Platform: "boss", Title: "BOSS 直聘", URL: "https://www.zhipin.com/", Fixed: true}
var normalSite = Site{ID: "normal", Session: browser.SessionNormal, Title: "常规浏览", Fixed: true}

var searchURLs = map[string]string{
	"duckduckgo": "https://duckduckgo.com/?q=",
	"bing":       "https://www.bing.com/search?q=",
	"baidu":      "https://www.baidu.com/s?wd=",
}

func (h *Host) loadSettings() {
	var sites []Site
	h.loadSetting(sitesKey, &sites)
	h.sites = make([]Site, 0, min(len(sites), maxSites))
	seen := make(map[string]bool)
	for _, site := range sites {
		if browser.ValidateURL(site.URL, h.deps.TestMode) != nil {
			continue
		}
		canonical, err := siteFor(browser.SessionJobs, site.URL)
		if err != nil || seen[canonical.ID] {
			continue
		}
		h.sites = append(h.sites, canonical)
		seen[canonical.ID] = true
		if len(h.sites) == maxSites {
			break
		}
	}
	var engine string
	h.loadSetting(engineKey, &engine)
	if searchURLs[engine] != "" {
		h.engine = engine
	}
}

func (h *Host) loadSetting(key string, dst any) {
	if h.deps.DB == nil {
		return
	}
	raw, err := h.deps.DB.GetSetting(context.Background(), key)
	if err == nil {
		err = json.Unmarshal(raw, dst)
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) && h.deps.Log != nil {
		h.deps.Log("无法读取浏览器设置 %s", key)
	}
}

func (h *Host) putSetting(key string, value any) error {
	if h.deps.DB == nil {
		return nil
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	if err := h.deps.DB.PutSetting(context.Background(), key, raw); err != nil {
		return errors.New("无法保存浏览器设置")
	}
	return nil
}

func (h *Host) SearchEngine() string {
	var engine string
	mygo.RunOnMain(func() { engine = h.engine })
	return engine
}

func (h *Host) SetSearchEngine(engine string) error {
	if searchURLs[engine] == "" {
		return errors.New("未知的搜索引擎")
	}
	err := errNoWindow
	mygo.RunOnMain(func() {
		if err = h.putSetting(engineKey, engine); err == nil {
			h.engine = engine
		}
	})
	return err
}

func (h *Host) findSite(id string) (Site, bool) {
	switch id {
	case bossSite.ID:
		return bossSite, true
	case normalSite.ID:
		return normalSite, true
	}
	for _, site := range h.sites {
		if site.ID == id {
			return site, true
		}
	}
	return Site{}, false
}

func siteFor(kind browser.SessionKind, address string) (Site, error) {
	switch kind {
	case browser.SessionBoss:
		return bossSite, nil
	case browser.SessionNormal:
		return normalSite, nil
	case browser.SessionJobs:
		platform := browser.PlatformOf(address)
		if platform != "" {
			target, err := url.Parse(address)
			if err == nil {
				return Site{ID: "jobs:" + platform, Session: kind, URL: address, Platform: platform, Title: target.Hostname()}, nil
			}
		}
		return Site{}, errors.New("无法识别站点")
	default:
		return Site{}, errors.New("未知的浏览器会话")
	}
}

func (h *Host) remember(site Site) error {
	if site.Fixed || (len(h.sites) > 0 && h.sites[0] == site) {
		return nil
	}
	sites := []Site{site}
	for _, existing := range h.sites {
		if len(sites) == maxSites {
			break
		}
		if existing.ID != site.ID {
			sites = append(sites, existing)
		}
	}
	return h.saveSites(sites)
}

func (h *Host) saveSites(sites []Site) error {
	if err := h.putSetting(sitesKey, sites); err != nil {
		return err
	}
	h.sites = sites
	return nil
}

func (h *Host) OpenURL(session browser.SessionKind, address string) error {
	err := errNoWindow
	mygo.RunOnMain(func() { err = h.openURL(session, strings.TrimSpace(address)) })
	return err
}

func (h *Host) openURL(session browser.SessionKind, address string) error {
	if err := browser.ValidateURL(address, h.deps.TestMode); err != nil {
		return err
	}
	site, err := siteFor(session, address)
	if err != nil {
		return err
	}
	return h.open(site, address)
}

func (h *Host) Navigate(input string) error {
	input = strings.TrimSpace(input)
	if input == "" {
		return errors.New("请输入地址或搜索词")
	}
	err := errNoWindow
	mygo.RunOnMain(func() {
		address, isURL := addressInput(input)
		session := browser.SessionNormal
		if t := h.tabs[h.active]; isURL && t != nil {
			session = t.page.Session()
		}
		if !isURL {
			address = searchURLs[h.engine] + url.QueryEscape(input)
		}
		err = h.openURL(session, address)
	})
	return err
}

func addressInput(input string) (string, bool) {
	if strings.Contains(input, "://") || strings.HasPrefix(input, "//") {
		if strings.HasPrefix(input, "//") {
			return "https:" + input, true
		}
		return input, true
	}
	if strings.IndexFunc(input, unicode.IsSpace) >= 0 {
		return "", false
	}
	if u, err := url.Parse("https://" + input); err == nil {
		host := u.Hostname()
		if strings.EqualFold(host, "localhost") || net.ParseIP(host) != nil ||
			(strings.Contains(host, ".") && !strings.HasPrefix(host, ".") && !strings.HasSuffix(host, ".")) {
			return u.String(), true
		}
	}
	scheme, _, ok := strings.Cut(input, ":")
	if ok && slices.Contains([]string{"about", "data", "file", "javascript", "mailto", "blob", "http", "https"}, strings.ToLower(scheme)) {
		return input, true
	}
	return "", false
}
