package main

// App 通知（PRG-14、PRG-17 提醒、PRG-13 对方要联系方式）：followup.Notifier 的宿主实现。
// - 面试护盾打开时全部静音（INT-15），托盘也不显示内容、不亮红点。
// - 默认不显示原文；隐私设置「通知中显示 HR 消息原文」打开才显示（notify.show_body）。
// - HR 回复让托盘图标亮朱红点，回到主窗口看过「待处理」后熄灭。
// - MyGo 的通知没有按钮：「定制简历」放在点开后的岗位页上（点通知直接打开）。

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"sync"

	"github.com/egoist/mygo"

	"cv/internal/followup"
)

//go:embed tray-dot-light.png
var trayDotLight []byte

//go:embed tray-dot-dark.png
var trayDotDark []byte

const settingShowBody = "notify.show_body"

type notifier struct {
	c *core
	// shielded 由面试护盾接线时填：护盾开着就静音
	shielded func(context.Context) bool

	mu     sync.Mutex
	unread bool
	sent   []followup.Notice // 自检模式只记下来，不弹系统通知
}

var notices = &notifier{}

func (n *notifier) showBody(ctx context.Context) bool {
	raw, err := n.c.DB.GetSetting(ctx, settingShowBody)
	if err != nil || len(raw) == 0 {
		return false
	}
	var on bool
	return json.Unmarshal(raw, &on) == nil && on
}

func (n *notifier) Notify(ctx context.Context, x followup.Notice) {
	if n.shielded != nil && n.shielded(ctx) {
		return
	}
	if checkMode() {
		n.mu.Lock()
		n.sent = append(n.sent, x)
		n.mu.Unlock()
		return
	}
	opts := mygo.NotificationOptions{ID: noticeID(x), Title: x.Title, Group: x.Kind}
	if x.Body != "" && n.showBody(ctx) {
		opts.Body = x.Body
	}
	if x.Kind == "hr_reply" && x.Tailor {
		opts.Subtitle = "可以为这个岗位定制简历"
	}
	if err := mygo.NewNotification(opts).Show(); err != nil {
		logf("通知：%v", err)
	}
	if x.Kind == "hr_reply" || x.Kind == "contact_request" {
		n.setUnread(true)
	}
}

// noticeID 把点开后去哪写进通知编号：App 退出后再点，OnNotificationClick 也能按它导航。
func noticeID(x followup.Notice) string {
	tailor := "0"
	if x.Tailor {
		tailor = "1"
	}
	return fmt.Sprintf("cv:%s:%d:%d:%d:%d:%s", x.Kind, x.ApplicationID, x.JobID, x.ProposalID, x.AgendaID, tailor)
}

// noticeTarget 是点通知后主窗口去的路由。
func noticeTarget(id string) string {
	parts := strings.Split(id, ":")
	if len(parts) != 7 || parts[0] != "cv" {
		return "/inbox"
	}
	num := func(s string) int64 { v, _ := strconv.ParseInt(s, 10, 64); return v }
	app, job, card, agenda := num(parts[2]), num(parts[3]), num(parts[4]), num(parts[5])
	switch {
	case parts[1] == "reminder" && agenda > 0:
		return fmt.Sprintf("/agenda?item=%d", agenda)
	case parts[6] == "1" && job > 0:
		return fmt.Sprintf("/jobs/%d", job)
	case card > 0:
		return fmt.Sprintf("/inbox/%d", card)
	case app > 0:
		return fmt.Sprintf("/applications/%d", app)
	}
	return "/inbox"
}

func (n *notifier) setUnread(on bool) {
	n.mu.Lock()
	changed := n.unread != on
	n.unread = on
	n.mu.Unlock()
	if changed {
		paintTrayIcon()
	}
}

// paintTrayIcon 按「有没有没看的回复」换托盘图标：平时是模板图，亮点时按菜单栏深浅选非模板图。
func paintTrayIcon() {
	tray.Lock()
	t := tray.tray
	tray.Unlock()
	if t == nil {
		return
	}
	notices.mu.Lock()
	unread := notices.unread
	notices.mu.Unlock()
	if unread && (notices.shielded == nil || !notices.shielded(context.Background())) {
		icon := trayDotLight
		if t.Dark() {
			icon = trayDotDark
		}
		_ = t.SetIcon(icon, false)
		return
	}
	_ = t.SetIcon(trayIcon, true)
}

// NoticesBinding 给页面：看过「待处理」时熄灭红点；隐私设置里的「通知中显示 HR 消息原文」。
type NoticesBinding struct{ c *core }

func (b NoticesBinding) Seen() { notices.setUnread(false) }

func (b NoticesBinding) ShowBody(ctx context.Context) bool { return notices.showBody(ctx) }

func (b NoticesBinding) SetShowBody(ctx context.Context, on bool) error {
	raw, _ := json.Marshal(on)
	return b.c.DB.PutSetting(ctx, settingShowBody, raw)
}
