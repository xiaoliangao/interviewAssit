package browser

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"net/url"
	"path"
	"strings"

	"github.com/egoist/mygo"
)

// 全 App 只创建一个后台页面，直到它销毁才开始下一个任务。
var hiddenSlot = make(chan struct{}, 1)

type HiddenPages struct {
	scheme string
	files  fs.FS
}

// NewHiddenPages 注册 App 内置资源，例如包含 pdf.js 的 embed.FS。
func NewHiddenPages(scheme string, files fs.FS) (HiddenPages, error) {
	if err := mygo.Protocol.Handle(scheme, mygo.FileServer(files)); err != nil {
		return HiddenPages{}, err
	}
	return HiddenPages{scheme: scheme, files: files}, nil
}

// WithPage 在后台 goroutine 调用。页面仅在 use 执行期间有效。
func (h HiddenPages) WithPage(ctx context.Context, name string, use func(*mygo.Window) error) error {
	if h.scheme == "" || !fs.ValidPath(name) || name == "." {
		return errors.New("后台页面路径无效")
	}
	if _, err := fs.Stat(h.files, name); err != nil {
		return err
	}
	if err := acquireHidden(ctx); err != nil {
		return err
	}
	defer releaseHidden()

	win := mygo.NewWindow(mygo.WindowOptions{
		Hidden: true,
		Page: mygo.PageOptions{
			Session:              mygo.NewEphemeralSession(),
			Untrusted:            true,
			BackgroundThrottling: mygo.ThrottlingOff,
		},
	})
	defer win.Destroy()
	assetPath := "/" + name
	if path.Base(name) == "index.html" {
		assetPath = strings.TrimSuffix(assetPath, "index.html")
	}
	address := url.URL{Scheme: h.scheme, Host: "app", Path: assetPath}
	win.Page().OnWillNavigate(func(e *mygo.NavigateEvent) {
		target, err := url.Parse(e.URL)
		if err != nil || target.Scheme != h.scheme || target.Host != "app" {
			e.PreventDefault()
		}
	})
	if err := Load(ctx, win.Page(), address.String()); err != nil {
		return err
	}
	return use(win)
}

// Eval 在内置页面运行固定脚本，返回 JSON。
func (h HiddenPages) Eval(ctx context.Context, name, script string) (json.RawMessage, error) {
	var result json.RawMessage
	err := h.WithPage(ctx, name, func(win *mygo.Window) error {
		value, err := win.Page().EvalContext(ctx, script)
		if err != nil {
			return err
		}
		result, err = json.Marshal(value)
		return err
	})
	return result, err
}

// Load 等待页面加载完成，避免在空白文档里执行脚本。
func Load(ctx context.Context, page *mygo.Page, address string) error {
	loaded := make(chan error, 1)
	notify := func(err error) {
		select {
		case loaded <- err:
		default:
		}
	}
	defer page.OnDidFinishLoad(func() { notify(nil) })()
	defer page.OnDidFailLoad(func(err *mygo.LoadError) { notify(err) })()
	if err := page.LoadURL(address); err != nil {
		return err
	}
	select {
	case err := <-loaded:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

func acquireHidden(ctx context.Context) error {
	select {
	case hiddenSlot <- struct{}{}:
		if err := ctx.Err(); err != nil {
			releaseHidden()
			return err
		}
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func releaseHidden() { <-hiddenSlot }
