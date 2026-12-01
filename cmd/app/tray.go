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
	tray    *mygo.Tray
	pending *time.Timer
}

var tray trayState

// startTray 在 WhenReady 里调；自检模式不建。
func startTray() {
	t, err := mygo.NewTray(mygo.TrayOptions{ID: "cv-main", Icon: trayIcon, IconIsTemplate: true, ToolTip: "求职"})
	if err != nil {
		logf("菜单栏图标：%v", err)
		return
	}
	tray.Lock()
	tray.tray = t
	tray.Unlock()
	refreshTray()
	// 待处理、任务变了就重排菜单；连着来的变更攒 300 毫秒一起算
	appCore.DB.Subscribe(func(change store.Change) {
		switch change.Table {
		case "proposals", "tasks", "settings":
			scheduleTrayRefresh()
		}
	})
}

func scheduleTrayRefresh() {
	tray.Lock()
	defer tray.Unlock()
	if tray.pending != nil {
		tray.pending.Stop()
	}
	tray.pending = time.AfterFunc(300*time.Millisecond, refreshTray)
}

// trayLines 是菜单最上面那几行灰字：后台在跑的任务。接上队列状态以后填（第 6 步 O）。
var trayLines = func(context.Context) []string { return nil }

// trayPause 是「暂停全部后台任务」那一项：返回当前是否已暂停和切换函数；队列没接上时为 nil。
var trayPause func(context.Context) (paused bool, toggle func())

// trayShield 是「面试护盾」那一项（PRG-14）：开着时托盘不显示后台任务和待处理数，只留结束护盾和打开窗口。
var trayShield func(context.Context) (on bool, toggle func())

func refreshTray() {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var items []*mygo.MenuItem
	shielded, toggleShield := false, func() {}
	if trayShield != nil {
		shielded, toggleShield = trayShield(ctx)
	}
	if shielded {
		items = append(items,
			&mygo.MenuItem{Label: "结束面试护盾", Click: func(*mygo.MenuItem, *mygo.Window) { go toggleShield() }},
			mygo.Separator(),
			&mygo.MenuItem{Label: "打开窗口", Click: func(*mygo.MenuItem, *mygo.Window) { openMainWindow("") }},
			&mygo.MenuItem{Label: "退出", Role: mygo.RoleQuit, Accelerator: "CmdOrCtrl+Q"})
		setTrayMenu(items)
		return
	}
	for _, line := range trayLines(ctx) {
		items = append(items, &mygo.MenuItem{Label: line, Disabled: true})
	}
	if len(items) > 0 {
		items = append(items, mygo.Separator())
	}
	pending := &mygo.MenuItem{Label: "待处理", Click: func(*mygo.MenuItem, *mygo.Window) { openMainWindow("/inbox") }}
	if cards, err := appCore.Cards.ListPending(ctx); err == nil && len(cards) > 0 {
		pending.Badge = strconv.Itoa(len(cards))
	}
	items = append(items, pending,
		&mygo.MenuItem{Label: "询问助手", Click: func(*mygo.MenuItem, *mygo.Window) { openMainWindow("assistant") }},
		mygo.Separator())
	if trayShield != nil {
		items = append(items, &mygo.MenuItem{Label: "开启面试护盾", Click: func(*mygo.MenuItem, *mygo.Window) { go toggleShield() }})
	}
	if trayPause != nil {
		paused, toggle := trayPause(ctx)
		label := "暂停全部后台任务"
		if paused {
			label = "继续全部后台任务"
		}
		items = append(items, &mygo.MenuItem{Label: label, Click: func(*mygo.MenuItem, *mygo.Window) { go toggle() }})
	}
	items = append(items,
		&mygo.MenuItem{Label: "打开窗口", Click: func(*mygo.MenuItem, *mygo.Window) { openMainWindow("") }},
		&mygo.MenuItem{Label: "退出", Role: mygo.RoleQuit, Accelerator: "CmdOrCtrl+Q"})
	setTrayMenu(items)
}

func setTrayMenu(items []*mygo.MenuItem) {
	tray.Lock()
	t := tray.tray
	tray.Unlock()
	if t != nil {
		t.SetMenu(mygo.NewMenu(items))
	}
}
