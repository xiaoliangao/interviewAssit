package main

import (
	"context"
	_ "embed"
	"strconv"
	"sync"
	"time"

	"github.com/egoist/mygo"

	"cv/internal/store"
)

// 菜单栏图标（模板图，由 scripts/make-mascot.py tray 生成）：主窗口关掉以后，从这里看后台在跑什么、
// 一键暂停、回到「待处理」或助手（BRW-12，原型 r5-tray）。
//
//go:embed tray.png
var trayIcon []byte

type trayState struct {
	sync.Mutex
	handle  *mygo.Tray
	pending *time.Timer
}

// startTray 在 WhenReady 里调；自检模式不建。
func (c *core) startTray() {
	t, err := mygo.NewTray(mygo.TrayOptions{ID: "cv-main", Icon: trayIcon, IconIsTemplate: true, ToolTip: "求职"})
	if err != nil {
		logf("菜单栏图标：%v", err)
		return
	}
	c.shell.tray.Lock()
	c.shell.tray.handle = t
	c.shell.tray.Unlock()
	c.refreshTray()
	// 待处理、任务变了就重排菜单；连着来的变更攒 300 毫秒一起算
	c.DB.Subscribe(func(change store.Change) {
		switch change.Table {
		case "proposals", "tasks", "settings":
			c.scheduleTrayRefresh()
		}
	})
}

func (c *core) scheduleTrayRefresh() {
	c.shell.tray.Lock()
	defer c.shell.tray.Unlock()
	if c.shell.tray.pending != nil {
		c.shell.tray.pending.Stop()
	}
	c.shell.tray.pending = time.AfterFunc(300*time.Millisecond, c.refreshTray)
}

func (c *core) refreshTray() {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var items []*mygo.MenuItem
	shielded, toggleShield := c.trayShield(ctx)
	if shielded {
		items = append(items,
			&mygo.MenuItem{Label: "结束面试护盾", Click: func(*mygo.MenuItem, *mygo.Window) { go toggleShield() }},
			mygo.Separator(),
			&mygo.MenuItem{Label: "打开窗口", Click: func(*mygo.MenuItem, *mygo.Window) { c.shell.openMainWindow("") }},
			&mygo.MenuItem{Label: "退出", Role: mygo.RoleQuit, Accelerator: "CmdOrCtrl+Q"})
		c.shell.setTrayMenu(items)
		return
	}
	for _, line := range c.trayLines(ctx) {
		items = append(items, &mygo.MenuItem{Label: line, Disabled: true})
	}
	if len(items) > 0 {
		items = append(items, mygo.Separator())
	}
	pending := &mygo.MenuItem{Label: "待处理", Click: func(*mygo.MenuItem, *mygo.Window) { c.shell.openMainWindow("/inbox") }}
	if cards, err := c.Cards.ListPending(ctx); err == nil && len(cards) > 0 {
		pending.Badge = strconv.Itoa(len(cards))
	}
	items = append(items, pending,
		&mygo.MenuItem{Label: "询问助手", Click: func(*mygo.MenuItem, *mygo.Window) { c.shell.openMainWindow("assistant") }},
		mygo.Separator())
	items = append(items, &mygo.MenuItem{Label: "开启面试护盾", Click: func(*mygo.MenuItem, *mygo.Window) { go toggleShield() }})
	paused, toggle := c.trayPause(ctx)
	label := "暂停全部后台任务"
	if paused {
		label = "继续全部后台任务"
	}
	items = append(items, &mygo.MenuItem{Label: label, Click: func(*mygo.MenuItem, *mygo.Window) { go toggle() }})
	items = append(items,
		&mygo.MenuItem{Label: "打开窗口", Click: func(*mygo.MenuItem, *mygo.Window) { c.shell.openMainWindow("") }},
		&mygo.MenuItem{Label: "退出", Role: mygo.RoleQuit, Accelerator: "CmdOrCtrl+Q"})
	c.shell.setTrayMenu(items)
}

func (s *appShell) setTrayMenu(items []*mygo.MenuItem) {
	s.tray.Lock()
	t := s.tray.handle
	s.tray.Unlock()
	if t != nil {
		t.SetMenu(mygo.NewMenu(items))
	}
}

func (c *core) trayShield(ctx context.Context) (bool, func()) {
	st, err := c.Progress.State(ctx)
	on := err == nil && st.On
	return on, func() {
		ctx := context.Background()
		var err error
		if on {
			err = c.Progress.End(ctx)
		} else {
			err = c.Progress.Start(ctx, time.Now().Add(time.Hour))
		}
		if err != nil {
			logf("面试护盾：%v", err)
		}
	}
}
