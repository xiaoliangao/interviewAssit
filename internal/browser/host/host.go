package host

import (
	"context"
	"errors"
	"math"
	"slices"
	"sync"
	"time"

	"cv/internal/browser"
	"cv/internal/store"
	"cv/pagescripts"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

type Deps struct {
	Sessions browser.Sessions
	Yielder  browser.Yielder
	DB       *store.DB
	Registry *store.Registry
	TestMode bool
	Log      func(string, ...any)
}

type Rect struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

func (r Rect) valid() bool {
	for _, n := range []float64{r.X, r.Y, r.Width, r.Height} {
		if math.IsNaN(n) || math.IsInf(n, 0) || math.Abs(n) > math.MaxInt32 {
			return false
		}
	}
	return r.Width >= 0 && r.Height >= 0
}

func (r Rect) visible() bool { return r.Width > 0 && r.Height > 0 }

type State struct {
	SiteID     string `json:"site_id"`
	URL        string `json:"url"`
	Title      string `json:"title"`
	Loading    bool   `json:"loading"`
	CanBack    bool   `json:"can_back"`
	CanForward bool   `json:"can_forward"`
}

type tab struct {
	view    *mygo.WebView
	page    browser.Page
	title   string
	loading bool
	// width 是这一页量出来放不下时的排版宽度（CSS 像素），0 表示按基准缩放就放得下；每次换页清零重量。
	width   float64
	measure int // 量宽度的轮次，窗口拖动时只认最后一次
}

type Host struct {
	deps Deps

	// 窗口、站点列表和设置值统一在主线程访问。
	win       *mygo.Window
	chrome    *mygo.WebView
	tabs      map[string]*tab
	slot      Rect
	active    string
	sites     []Site
	engine    string
	dragSlots []fileDrag
	lastState State

	listenMu sync.Mutex
	next     uint64
	listen   map[uint64]func(State)
}

var errNoWindow = errors.New("浏览器窗口未打开")
var errNoSite = errors.New("找不到该站点")

func New(deps Deps) *Host {
	h := &Host{deps: deps, engine: "duckduckgo"}
	h.loadSettings()
	return h
}

func (h *Host) Show() error {
	err := browser.ErrPageClosed
	mygo.RunOnMain(func() {
		err = h.show()
	})
	return err
}

func (h *Host) show() error {
	if h.win != nil {
		h.win.Show()
		h.win.Focus()
		return nil
	}
	win := mygo.NewWindow(mygo.WindowOptions{
		Title: "浏览器", Width: 1200, Height: 800, Hidden: true,
		MinWidth: 680, MinHeight: 420,
		TitleBarStyle: mygo.TitleBarHidden, TrafficLightPosition: &mygo.Point{X: 20, Y: 22},
		Transparent: true, Vibrancy: mygo.VibrancySidebar,
		Content: ui.View(h.content),
	})
	chrome, err := win.NewWebView(mygo.WebViewOptions{Transparent: true, URL: "/?vibrancy#/browser"})
	if err != nil {
		win.Destroy()
		return errors.New("无法创建浏览器界面")
	}
	h.win, h.chrome, h.tabs = win, chrome, make(map[string]*tab)
	win.OnClosed(func() {
		for _, t := range h.tabs {
			browser.CloseSiteView(t.view, t.page)
		}
		h.win, h.chrome, h.tabs = nil, nil, nil
		h.active, h.slot, h.dragSlots = "", Rect{}, nil
		h.changed()
	})
	win.Show()
	win.Focus()
	win.Invalidate()
	return nil
}

func (h *Host) content(c *ui.Context) {
	ui.Box(c).Fill().Children(func() {
		if h.chrome == nil {
			return
		}
		ui.WebView(c, h.chrome).Absolute().Fill()
		scale := float32(h.chrome.Page().ZoomFactor())
		if t := h.tabs[h.active]; t != nil && h.slot.visible() {
			r := h.slot
			ui.WebView(c, t.view).Absolute().Left(float32(r.X)*scale).Top(float32(r.Y)*scale).
				Size(float32(r.Width)*scale, float32(r.Height)*scale).Radius(12)
		}
		for _, drag := range h.dragSlots {
			r := drag.rect
			c.Key(drag.id)
			ui.Box(c).Absolute().Left(float32(r.X)*scale).Top(float32(r.Y)*scale).
				Size(float32(r.Width)*scale, float32(r.Height)*scale).DragData(drag.data)
		}
	})
}

func (h *Host) SetSlot(rect Rect) error {
	if !rect.valid() {
		return errors.New("站点视图位置无效")
	}
	err := errNoWindow
	mygo.RunOnMain(func() {
		if h.win != nil {
			h.slot = rect
			if t := h.tabs[h.active]; t != nil {
				h.fit(t)
				h.measureLater(t, 300*time.Millisecond)
			}
			h.win.Invalidate()
			err = nil
		}
	})
	return err
}

func (h *Host) ActivePage() browser.Page {
	var page browser.Page
	mygo.RunOnMain(func() {
		if t := h.tabs[h.active]; t != nil {
			page = t.page
		}
	})
	return page
}

func (h *Host) OpenHidden(ctx context.Context, kind browser.SessionKind, rawURL string) (browser.Page, func(), error) {
	return h.deps.Sessions.OpenHidden(ctx, kind, rawURL, h.deps.TestMode)
}

func (h *Host) ClearSession(kind browser.SessionKind) error {
	return h.deps.Sessions.ClearSession(kind)
}

func (h *Host) State() State {
	var state State
	mygo.RunOnMain(func() { state = h.state() })
	return state
}

func (h *Host) state() State {
	t := h.tabs[h.active]
	if t == nil || t.view.IsDestroyed() {
		return State{}
	}
	p := t.view.Page()
	return State{
		SiteID: h.active, URL: p.URL(), Title: t.title,
		Loading: t.loading || p.IsLoading(), CanBack: p.CanGoBack(), CanForward: p.CanGoForward(),
	}
}

func (h *Host) OnState(fn func(State)) (off func()) {
	h.listenMu.Lock()
	if h.listen == nil {
		h.listen = make(map[uint64]func(State))
	}
	h.next++
	id := h.next
	h.listen[id] = fn
	h.listenMu.Unlock()
	return func() {
		h.listenMu.Lock()
		delete(h.listen, id)
		h.listenMu.Unlock()
	}
}

func (h *Host) changed() {
	state := h.state()
	if h.lastState == state {
		return
	}
	h.lastState = state
	h.listenMu.Lock()
	listeners := make([]func(State), 0, len(h.listen))
	for _, fn := range h.listen {
		listeners = append(listeners, fn)
	}
	h.listenMu.Unlock()
	for _, fn := range listeners {
		fn(state)
	}
}

func (h *Host) open(site Site, address string) error { return h.openTab(site, address, nil) }

// OpenGuarded 在可见的浏览器窗口里打开一页给网申助手（第 9 步 A）：建好标签页后先装导航保护、
// 挂好导航回调，再加载地址。release 撤掉保护和回调（页面留给你继续看）。
func (h *Host) OpenGuarded(session browser.SessionKind, address string, permit func(string) bool, navigated func(browser.Page, string)) (browser.Page, func(), error) {
	var page browser.Page
	var off func()
	err := errNoWindow
	mygo.RunOnMain(func() {
		if err = browser.ValidateURL(address, h.deps.TestMode); err != nil {
			return
		}
		var site Site
		if site, err = siteFor(session, address); err != nil {
			return
		}
		err = h.openTab(site, address, func(t *tab) error {
			page = t.page
			if err := browser.SetNavigationGuard(t.page, permit); err != nil {
				return err
			}
			if navigated == nil {
				return nil
			}
			var err error
			off, err = browser.AfterSiteNavigation(t.page, func(url string) { navigated(t.page, url) })
			return err
		})
	})
	if err != nil {
		return nil, nil, err
	}
	release := func() {
		mygo.RunOnMain(func() {
			if off != nil {
				off()
			}
			_ = browser.SetNavigationGuard(page, nil)
		})
	}
	return page, release, nil
}

// openTab 打开（或切到）站点的标签页；before 在加载地址之前调用（装导航保护用）。
func (h *Host) openTab(site Site, address string, before func(*tab) error) error {
	if err := h.show(); err != nil {
		return err
	}
	t := h.tabs[site.ID]
	created := t == nil
	if created {
		var err error
		t, err = h.newTab(site)
		if err != nil {
			return err
		}
		if address == "" {
			address = site.URL
		}
	}
	if err := h.remember(site); err != nil {
		if created {
			h.closeTab(site.ID)
		}
		return err
	}
	h.active = site.ID
	h.fit(t)
	h.win.Invalidate()
	if before != nil {
		if err := before(t); err != nil {
			return err
		}
	}
	if address == "" {
		h.changed()
		return nil
	}
	return h.load(t, address)
}

func (h *Host) newTab(site Site) (*tab, error) {
	view, page, err := h.deps.Sessions.NewSiteView(h.win, site.Session, h.deps.TestMode, func(page browser.Page) {
		if h.deps.Yielder != nil && h.active == site.ID && h.tabs[site.ID] != nil && h.tabs[site.ID].page == page {
			if platform := page.Platform(); platform != "" {
				h.deps.Yielder.Yield(platform, browser.YieldFor)
			}
		}
	})
	if err != nil {
		return nil, err
	}
	t := &tab{view: view, page: page}
	h.tabs[site.ID] = t
	p := view.Page()
	p.OnPageTitleUpdated(func(event *mygo.TitleEvent) {
		t.title = event.Title
		h.changed()
	})
	p.OnWillNavigate(func(event *mygo.NavigateEvent) {
		if browser.ValidateURL(event.URL, h.deps.TestMode) == nil {
			t.loading = true
			t.width = 0
			h.changed()
		}
	})
	p.OnDidNavigate(func(string) { h.changed() })
	finished := func() {
		t.loading = false
		h.changed()
		// 有的页面加载完还在补内容，过一会儿再量一次
		h.measureLater(t, 0)
		h.measureLater(t, 1500*time.Millisecond)
	}
	p.OnDidFinishLoad(finished)
	p.OnDidFailLoad(func(*mygo.LoadError) { finished() })
	return t, nil
}

func (h *Host) closeTab(id string) {
	if t := h.tabs[id]; t != nil {
		delete(h.tabs, id)
		browser.CloseSiteView(t.view, t.page)
	}
}

func (h *Host) load(t *tab, address string) error {
	t.title, t.loading = "", true
	err := t.view.Page().LoadURL(address)
	if err != nil {
		t.loading = false
		h.changed()
		return errors.New("无法打开网页")
	}
	h.changed()
	return nil
}

func (h *Host) Back()    { h.control((*mygo.Page).GoBack) }
func (h *Host) Forward() { h.control((*mygo.Page).GoForward) }
func (h *Host) Reload()  { h.control((*mygo.Page).Reload) }
func (h *Host) Stop() {
	mygo.RunOnMain(func() {
		if t := h.tabs[h.active]; t != nil {
			t.loading = false
			t.view.Page().Stop()
			h.changed()
		}
	})
}

func (h *Host) control(action func(*mygo.Page)) {
	mygo.RunOnMain(func() {
		if t := h.tabs[h.active]; t != nil {
			action(t.view.Page())
			h.changed()
		}
	})
}

func (h *Host) Sites() []Site {
	var sites []Site
	mygo.RunOnMain(func() {
		sites = append([]Site{bossSite}, h.sites...)
		sites = append(sites, normalSite)
	})
	return sites
}

func (h *Host) Open(siteID string) error {
	err := errNoSite
	mygo.RunOnMain(func() {
		site, ok := h.findSite(siteID)
		if !ok {
			return
		}
		err = h.open(site, "")
	})
	return err
}

func (h *Host) RemoveSite(id string) error {
	err := errNoSite
	mygo.RunOnMain(func() {
		if err = h.removeSite(id); err != nil {
			return
		}
		if h.win != nil {
			h.win.Invalidate()
		}
		h.changed()
	})
	return err
}

func (h *Host) removeSite(id string) error {
	if id == bossSite.ID || id == normalSite.ID {
		return errors.New("固定站点不可移除")
	}
	i := slices.IndexFunc(h.sites, func(site Site) bool { return site.ID == id })
	if i < 0 {
		return errNoSite
	}

	next := h.active
	if next == id {
		// 侧栏顺序是 BOSS、最近使用的网申站点、常规浏览。
		previous := bossSite
		if i > 0 {
			previous = h.sites[i-1]
		}
		next = previous.ID
		if h.tabs[next] == nil {
			t, err := h.newTab(previous)
			if err != nil {
				return err
			}
			// 先准备上一页，若导航或保存失败，仍保留原条目和当前页。
			defer func() {
				if h.active != next {
					h.closeTab(next)
				}
			}()
			if err := h.load(t, previous.URL); err != nil {
				return err
			}
		}
	}
	if err := h.saveSites(slices.Delete(slices.Clone(h.sites), i, i+1)); err != nil {
		return err
	}
	h.active = next
	h.closeTab(id)
	h.fit(h.tabs[next])
	return nil
}

// DebugViews 只给 App 的自检用：浏览器界面本身、当前站点视图和站点区域（CSS 像素）。
// 窗口截图只画原生层，自检要分别截两个视图再拼起来。窗口没开时都是空。
func (h *Host) DebugViews() (chrome, site *mygo.WebView, slot Rect) {
	mygo.RunOnMain(func() {
		chrome, slot = h.chrome, h.slot
		if t := h.tabs[h.active]; t != nil {
			site = t.view
		}
	})
	return chrome, site, slot
}

// DebugTabPIDs 只返回内容进程号，诊断不需要记录站点地址或页面标题。
func (h *Host) DebugTabPIDs() (chrome, active int, background []int) {
	mygo.RunOnMain(func() {
		if h.chrome != nil {
			chrome = h.chrome.Page().ProcessID()
		}
		for id, t := range h.tabs {
			pid := t.view.Page().ProcessID()
			if id == h.active {
				active = pid
			} else {
				background = append(background, pid)
			}
		}
	})
	slices.Sort(background)
	return
}

// 站点页面按站点区域的宽度等比缩放（12-01 改，BRW-17）：国内招聘网站大多按 1200～1280 的桌面宽度排版，
// 区域比这窄时右边会被切掉，又不好横着滚。所以先按「区域宽 ÷ 1280」等比缩小，窗口一变就跟着变；
// 页面加载完再量实际排版宽度，还放不下就缩到刚好放下。最小 50%，再小字就看不清了；最大 100%，不放大。
// 用的是网页视图自己的缩放（和 Safari 的 ⌘−一样），不动页面里的任何东西。
const (
	fitWidth = 1280.0
	minZoom  = 0.5
)

func fitZoom(slotWidth float64) float64 {
	return zoomFor(slotWidth, fitWidth)
}

// zoomFor：宽 layout 的页面放进宽 slotWidth 的区域要缩到多少，取两位小数，夹在 minZoom 和 1 之间。
func zoomFor(slotWidth, layout float64) float64 {
	if slotWidth <= 0 || layout <= 0 || slotWidth >= layout {
		return 1
	}
	return max(minZoom, math.Floor(slotWidth/layout*100)/100)
}

// tabZoom：基准缩放，量出来放不下的页面再按它的实际宽度缩小。
func tabZoom(slotWidth, measured float64) float64 {
	z := fitZoom(slotWidth)
	if measured > 0 {
		z = min(z, zoomFor(slotWidth, measured))
	}
	return z
}

// measureLater 过 delay 以后量一次当前页面的排版宽度；放不下就记下宽度、重新定缩放。
// 量的脚本只读尺寸（pagescripts/page/layout-width.js），在隔离环境里跑，不经过平台限频。
func (h *Host) measureLater(t *tab, delay time.Duration) {
	t.measure++
	round := t.measure
	time.AfterFunc(delay, func() {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		script := pagescripts.Script("page/layout-width")
		raw, err := t.page.Eval(ctx, "", script.Body, nil)
		var size struct {
			Scroll float64 `json:"scroll"`
			View   float64 `json:"view"`
		}
		if err != nil || script.Decode(raw, &size) != nil {
			return
		}
		mygo.RunOnMain(func() {
			if t.measure != round || h.tabs[h.active] != t {
				return
			}
			// 多出几个像素多半是滚动条或取整，不算放不下
			if size.Scroll > size.View+4 {
				t.width = size.Scroll
			}
			h.fit(t)
		})
	})
}

// fit 在主线程调用：按当前站点区域给这个站点视图定缩放，没变就不动。
func (h *Host) fit(t *tab) {
	if t == nil || t.view == nil || t.view.IsDestroyed() || !h.slot.visible() {
		return
	}
	want := tabZoom(h.slot.Width, t.width)
	if page := t.view.Page(); math.Abs(page.ZoomFactor()-want) > 0.005 {
		page.SetZoomFactor(want)
	}
}
