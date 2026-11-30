package main

import (
	"context"

	"github.com/egoist/mygo"

	"cv/internal/browser"
	"cv/internal/browser/host"
)

// browserState：浏览器窗口当前站点、地址、加载状态变了，发给 App 自己的页面（站点页面收不到）。
var browserState = mygo.NewEvent[host.State]("browser:state")

// BrowserBinding 是给界面的「Browser」：宿主自己的方法（窗口、站点、地址栏、复制模式、设置）
// 再加一个系统版本提示（BRW-02）。
type BrowserBinding struct {
	host.Bindings
	osWarning string
}

// OSWarning：macOS 14 以下具名会话不能持久时的提示，没有问题返回空串。
func (b BrowserBinding) OSWarning(context.Context) (string, error) { return b.osWarning, nil }

// openBrowserHost 建浏览器宿主并绑定给界面；队列在你操作站点窗口时让出（BRW-06）。
func openBrowserHost(c *core, testMode bool) (BrowserBinding, func()) {
	h := host.New(host.Deps{
		Sessions: browser.NewSessions(), Yielder: c.Queue, DB: c.DB, Registry: c.DB.Registry(c.Sealer),
		TestMode: testMode, Log: logf,
	})
	c.Browser = h
	binding := BrowserBinding{Bindings: h.Bindings()}
	if version, err := browser.OSVersion(); err != nil {
		logf("读不到系统版本：%v", err)
	} else if err := browser.CheckOS(version); err != nil {
		binding.osWarning = err.Error()
		logf("%v", err)
	}
	off := h.OnState(func(s host.State) { _ = browserState.Broadcast(s) })
	return binding, off
}
