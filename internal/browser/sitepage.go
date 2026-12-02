package browser

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"cv/native/webkitworld"
	"github.com/egoist/mygo"
)

var errNavigation = errors.New("浏览器只允许打开 HTTPS 网址")
var errLoad = errors.New("网页加载失败")

// 详情通常限时 25 秒，收信限时 1 分钟。额外余量留给多屏读取和平台的限频等待。
const hiddenSiteMaxAge = 3 * time.Minute

func ValidateURL(rawURL string, testMode bool) error {
	u, err := url.Parse(rawURL)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Opaque != "" {
		return errNavigation
	}
	if u.Scheme == "https" {
		return CheckHostLiteral(u.Hostname(), false)
	}
	if testMode && u.Scheme == "http" && (u.Hostname() == "127.0.0.1" || strings.EqualFold(u.Hostname(), "localhost")) {
		return nil
	}
	return errNavigation
}

type sitePage struct {
	kind       SessionKind
	testMode   bool
	page       *mygo.Page
	world      *World
	closed     func() bool
	done       chan struct{}
	postHidden func(func())
	navigation atomic.Pointer[navigationPolicy]
}

var _ Page = (*sitePage)(nil)

// NewSiteView 在主线程上把原生视图的创建和隔离环境的挂载放在同一个回调内。
func (s Sessions) NewSiteView(win *mygo.Window, kind SessionKind, testMode bool, onActivity func(Page)) (*mygo.WebView, Page, error) {
	session, err := s.get(kind)
	if err != nil {
		return nil, nil, err
	}
	var view *mygo.WebView
	var p *sitePage
	err = ErrPageClosed
	mygo.RunOnMain(func() {
		if win.IsDestroyed() {
			return
		}
		native, e := webkitworld.NewWorld()
		if e != nil {
			err = e
			return
		}
		if err = native.CaptureViews(win); err != nil {
			_ = native.Close()
			return
		}
		view, err = win.NewWebView(mygo.WebViewOptions{Page: mygo.PageOptions{Session: session, Untrusted: true}})
		if err != nil {
			_ = native.Close()
			return
		}
		p = newSitePage(kind, testMode, view.Page(), &World{native: native}, view.IsDestroyed)
		if err = native.AttachNewView(win, func() {
			if !p.closed() && onActivity != nil {
				onActivity(p)
			}
		}); err != nil {
			_ = native.Close()
			view.Destroy()
			return
		}
		p.setPolicy(win)
	})
	if err != nil {
		return nil, nil, err
	}
	return view, p, nil
}

// CloseSiteView 仅用于独立移除一个视图；整窗销毁也会销毁各原生视图。
func CloseSiteView(view *mygo.WebView, page Page) {
	p, ok := page.(*sitePage)
	if !ok {
		return
	}
	mygo.RunOnMain(func() {
		p.close()
		view.Destroy()
	})
}

func (s Sessions) OpenHidden(ctx context.Context, kind SessionKind, rawURL string, testMode bool) (Page, func(), error) {
	return s.openHidden(ctx, kind, rawURL, testMode, nil)
}

func (s Sessions) openHidden(ctx context.Context, kind SessionKind, rawURL string, testMode bool, permit func(string) bool) (Page, func(), error) {
	if err := ValidateURL(rawURL, testMode); err != nil {
		return nil, nil, err
	}
	session, err := s.get(kind)
	if err != nil {
		return nil, nil, err
	}
	if err := acquireHidden(ctx); err != nil {
		return nil, nil, err
	}
	type openedPage struct {
		page    *sitePage
		release func()
		err     error
	}
	opened := make(chan openedPage)
	var start sync.Once
	// 生成绑定时 MyGo 不启动 UI 循环，后台任务也必须能退出。
	mygo.App.WhenReady(func() {
		started := false
		start.Do(func() { started = true })
		if !started {
			return
		}
		if ctx.Err() != nil {
			releaseHidden()
			return
		}
		win := mygo.NewWindow(mygo.WindowOptions{Hidden: true, Page: mygo.PageOptions{
			Session: session, Untrusted: true,
		}})
		world, err := AttachWorld(win, "")
		if err != nil {
			win.Destroy()
			releaseHidden()
			select {
			case opened <- openedPage{err: err}:
			case <-ctx.Done():
			}
			return
		}
		var released atomic.Bool
		p := newSitePage(kind, testMode, win.Page(), world, func() bool {
			return released.Load() || win.IsDestroyed()
		})
		p.postHidden = mygo.App.WhenReady
		p.setNavigationGuard(permit)
		p.setPolicy(nil)
		destroy := func(expired bool) {
			if released.CompareAndSwap(false, true) {
				if expired {
					slog.Warn("后台站点页面超时，正在关闭", "session", kind, "max_age", hiddenSiteMaxAge)
				}
				mygo.App.WhenReady(win.Destroy)
			}
		}
		deadline := time.AfterFunc(hiddenSiteMaxAge, func() { destroy(true) })
		win.OnClosed(func() {
			released.Store(true)
			deadline.Stop()
			close(p.done)
			releaseHidden()
		})
		select {
		case opened <- openedPage{page: p, release: func() { destroy(false) }}:
		case <-ctx.Done():
			win.Destroy()
		}
	})
	select {
	case <-ctx.Done():
		// UI 还未接手时归还名额，已接手时由 UI 回调清理。
		start.Do(releaseHidden)
		return nil, nil, ctx.Err()
	case result := <-opened:
		if result.err != nil {
			return nil, nil, result.err
		}
		if err := result.page.Navigate(ctx, rawURL); err != nil {
			result.release()
			return nil, nil, err
		}
		return result.page, result.release, nil
	}
}

func newSitePage(kind SessionKind, testMode bool, page *mygo.Page, world *World, closed func() bool) *sitePage {
	return &sitePage{kind: kind, testMode: testMode, page: page, world: world, closed: closed, done: make(chan struct{})}
}

func (p *sitePage) close() {
	select {
	case <-p.done:
	default:
		close(p.done)
		_ = p.world.native.Close()
	}
}

func (p *sitePage) setPolicy(parent *mygo.Window) {
	p.page.OnWillNavigate(func(event *mygo.NavigateEvent) {
		if ValidateURL(event.URL, p.testMode) != nil || !p.permitsNavigation(event.URL) {
			event.PreventDefault()
		}
	})
	if parent == nil {
		return
	}
	p.page.SetWindowOpenHandler(func(req mygo.WindowOpenRequest) *mygo.WindowOptions {
		if !req.UserInitiated || ValidateURL(req.URL, p.testMode) != nil || !p.permitsNavigation(req.URL) || !p.world.native.ConsumePopupGesture() {
			return nil
		}
		// MyGo 用发起视图的会话与 WebKit 的弹窗配置，保留 opener。
		var off func()
		off = mygo.App.OnWindowCreated(func(child *mygo.Window) {
			if child.Parent() != parent {
				return
			}
			off()
			child.Page().OnWillNavigate(func(event *mygo.NavigateEvent) {
				if ValidateURL(event.URL, p.testMode) != nil || !p.permitsNavigation(event.URL) {
					event.PreventDefault()
				}
			})
		})
		return &mygo.WindowOptions{Parent: parent, Page: mygo.PageOptions{Untrusted: true}}
	})
}

func (p *sitePage) Session() SessionKind { return p.kind }
func (p *sitePage) Platform() string     { return PlatformOf(p.URL()) }
func (p *sitePage) URL() string          { return p.page.URL() }

func (p *sitePage) Navigate(ctx context.Context, address string) error {
	if p.closed() {
		return ErrPageClosed
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := ValidateURL(address, p.testMode); err != nil {
		return err
	}
	if !p.permitsNavigation(address) {
		return ErrLeaveSite
	}
	result := make(chan error, 1)
	notify := func(err error) {
		select {
		case result <- err:
		default:
		}
	}
	defer p.page.OnDidFinishLoad(func() { notify(nil) })()
	defer p.page.OnDidFailLoad(func(*mygo.LoadError) { notify(errLoad) })()
	defer p.page.OnWillNavigate(func(event *mygo.NavigateEvent) {
		if err := ValidateURL(event.URL, p.testMode); err != nil {
			notify(err)
		} else if !p.permitsNavigation(event.URL) {
			notify(ErrLeaveSite)
		}
	})()
	var loadErr error
	if err := p.callPage(ctx, func() { loadErr = p.page.LoadURL(address) }); err != nil {
		return err
	}
	if loadErr != nil {
		return errLoad
	}
	select {
	case err := <-result:
		return p.operationError(ctx, err)
	case <-p.done:
		return ErrPageClosed
	case <-ctx.Done():
		return p.operationError(ctx, ctx.Err())
	}
}

func (p *sitePage) Frames(ctx context.Context) ([]Frame, error) {
	if err := p.operationError(ctx, nil); err != nil {
		return nil, err
	}
	frames, err := p.world.frames(ctx)
	return frames, p.operationError(ctx, err)
}

func (p *sitePage) Eval(ctx context.Context, frame FrameRef, body string, data any) (json.RawMessage, error) {
	if err := p.operationError(ctx, nil); err != nil {
		return nil, err
	}
	diagnostics := p.testMode && p.Platform() == "local"
	result, err := p.world.eval(ctx, frame, body, data, diagnostics)
	return result, p.operationError(ctx, err)
}

func (p *sitePage) operationError(ctx context.Context, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if p.closed() {
		return ErrPageClosed
	}
	return err
}

// 隐藏页的 UI 调用可能排在正在退出的主线程上，等待方需独立响应取消。
func (p *sitePage) callPage(ctx context.Context, call func()) error {
	if err := p.operationError(ctx, nil); err != nil {
		return err
	}
	if p.postHidden == nil {
		call()
		return p.operationError(ctx, nil)
	}
	done := make(chan struct{})
	p.postHidden(func() {
		defer close(done)
		if p.operationError(ctx, nil) == nil {
			call()
		}
	})
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-p.done:
		return p.operationError(ctx, ErrPageClosed)
	case <-done:
		return p.operationError(ctx, nil)
	}
}

func (p *sitePage) loading(ctx context.Context) (bool, error) {
	var loading bool
	if err := p.callPage(ctx, func() { loading = p.page.IsLoading() }); err != nil {
		return false, err
	}
	return loading, nil
}

func (p *sitePage) WaitIdle(ctx context.Context, quiet time.Duration) error {
	start := time.Now()
	var token string
	for {
		delay := 25 * time.Millisecond
		loading, err := p.loading(ctx)
		if err != nil {
			return err
		}
		if loading {
			start = time.Now()
		} else {
			result, err := p.Eval(ctx, "", `
				if (document.readyState !== "complete" || !globalThis.__cvFrameToken) return null;
				return {token: globalThis.__cvFrameToken, quietMs: performance.now() - globalThis.__cvLastMutation};
			`, nil)
			if err != nil {
				loading, loadErr := p.loading(ctx)
				if loadErr != nil {
					return loadErr
				}
				if !loading {
					return err
				}
			}
			var doc struct {
				Token   string  `json:"token"`
				QuietMS float64 `json:"quietMs"`
			}
			if err == nil {
				if err := json.Unmarshal(result, &doc); err != nil {
					return ErrScriptResult
				}
			}
			if token != "" && doc.Token != token {
				start = time.Now()
			}
			token = doc.Token
			if token != "" {
				// 两个计时都满足才可能就绪；到时再跨进程核对，期间的 DOM 变化由网页记录。
				left := max(quiet-time.Since(start), quiet-time.Duration(doc.QuietMS*float64(time.Millisecond)))
				if left <= 0 {
					loading, err := p.loading(ctx)
					if err != nil || !loading {
						return err
					}
				} else {
					delay = min(left, 500*time.Millisecond)
				}
			}
		}
		select {
		case <-ctx.Done():
			return p.operationError(ctx, ctx.Err())
		case <-p.done:
			return ErrPageClosed
		case <-time.After(delay):
		}
	}
}
