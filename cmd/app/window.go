package main

import (
	"sync"

	"github.com/egoist/mygo"

	"cv/internal/browser"
)

// 窗口、托盘和站点会话随本次宿主运行共用。
type appShell struct {
	windowMu sync.Mutex
	win      *mygo.Window
	tray     trayState
	sessions browser.Sessions
	ocr      textRecognizer
}

func (s *appShell) mainWindow() *mygo.Window {
	s.windowMu.Lock()
	defer s.windowMu.Unlock()
	return s.win
}

// shellOpen 让主窗口的页面去某处：路由（如 "/inbox"）或 "assistant"（打开助手浮窗）。托盘菜单用。
var shellOpen = mygo.NewEvent[string]("shell:open")

// openMainWindow 打开主窗口并让页面去 target（路由如 "/inbox"，"assistant" 是打开助手浮窗，空串不动）：
// 开着就拿到前面、发事件；关掉了就重新建，target 放进地址（新页面还没挂上事件监听）。
// 主窗口关掉时整个窗口连同网页一起销毁，App 留在菜单栏继续跑后台任务（BRW-12、14）。
// 在主线程调（WhenReady、菜单点击、OnActivate）。
func (s *appShell) openMainWindow(target string) *mygo.Window {
	win := s.mainWindow()
	if win != nil && !win.IsDestroyed() {
		win.Show()
		win.Focus()
		if target != "" {
			_ = shellOpen.Emit(win, target)
		}
		return win
	}
	// ?vibrancy 让页面把侧栏底色让给系统材质；&assistant 打开后直接展开助手
	address := "/?vibrancy"
	switch {
	case target == "assistant":
		address += "&assistant"
	case target != "":
		address += "#" + target
	}
	win = mygo.NewWindow(mygo.WindowOptions{
		Title:     "CV",
		Width:     1280,
		Height:    800,
		MinWidth:  640,
		MinHeight: 480,
		// 标题栏隐藏、窗口按钮压在侧栏上，侧栏透出系统半透明材质（DESIGN.md「窗口」）。
		TitleBarStyle:        mygo.TitleBarHidden,
		TrafficLightPosition: &mygo.Point{X: 20, Y: 22},
		Transparent:          true,
		Vibrancy:             mygo.VibrancySidebar,
		BackgroundColor:      "light-dark(#ffffff, #1e1e1e)",
		// Opens where the user left it last time.
		StateKey: "main",
		URL:      address,
	})
	s.windowMu.Lock()
	s.win = win
	s.windowMu.Unlock()
	win.OnClosed(func() {
		s.windowMu.Lock()
		if s.win == win {
			s.win = nil
		}
		s.windowMu.Unlock()
	})
	return win
}
