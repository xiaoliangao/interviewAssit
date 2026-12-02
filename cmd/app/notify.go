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
	"time"

	"github.com/egoist/mygo"

	"cv/internal/followup"
	"cv/internal/store"
)

//go:embed tray-dot-light.png
var trayDotLight []byte

//go:embed tray-dot-dark.png
var trayDotDark []byte

const settingShowBody = "notify.show_body"

type notifier struct {
	db     *store.DB
	shell  *appShell
	shield followup.Shield

	mu     sync.Mutex
	unread bool
	sent   []followup.Notice // 自检模式只记下来，不弹系统通知
}

func (n *notifier) shielded(ctx context.Context) bool {
	state, err := n.shield.State(ctx)
	return err == nil && state.On
}

func (n *notifier) showBody(ctx context.Context) bool {
	raw, err := n.db.GetSetting(ctx, settingShowBody)
	if err != nil || len(raw) == 0 {
		return false
	}
	var on bool
	return json.Unmarshal(raw, &on) == nil && on
}

// 设置 · 通知（11-30 加）：三类系统通知和托盘红点各一个开关，默认都开；存在 settings 的 notify.<类别>。
// 关掉某一类只是不弹系统通知，「待处理」里照样有卡片。
var noticeKinds = []string{"hr_reply", "contact_request", "reminder"}

const settingTrayDot = "notify.tray_dot"

func (n *notifier) enabled(ctx context.Context, key string) bool {
	raw, err := n.db.GetSetting(ctx, key)
	if err != nil || len(raw) == 0 {
		return true
	}
	var on bool
	return json.Unmarshal(raw, &on) != nil || on
}

func (n *notifier) Notify(ctx context.Context, x followup.Notice) {
	if n.shielded(ctx) {
		return
	}
	if !n.enabled(ctx, "notify."+x.Kind) {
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
	// 送达要等系统（第一次还要等你在系统弹窗里允许通知），不能让调用方（后台任务）一直等：
	// 另起一个去送，最多等一分钟（12-01：Show() 不设时限时把两条邮件识别任务挂住了）
	go func() {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
		defer cancel()
		if err := mygo.NewNotification(opts).ShowContext(ctx); err != nil {
			logf("通知：%v", err)
		}
	}()
	if (x.Kind == "hr_reply" || x.Kind == "contact_request") && n.enabled(ctx, settingTrayDot) {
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
		n.paintTrayIcon()
	}
}

// paintTrayIcon 按「有没有没看的回复」换托盘图标：平时是模板图，亮点时按菜单栏深浅选非模板图。
func (n *notifier) paintTrayIcon() {
	n.shell.tray.Lock()
	t := n.shell.tray.handle
	n.shell.tray.Unlock()
	if t == nil {
		return
	}
	n.mu.Lock()
	unread := n.unread
	n.mu.Unlock()
	if unread && !n.shielded(context.Background()) {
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

func (b NoticesBinding) Seen() { b.c.notices.setUnread(false) }

func (b NoticesBinding) ShowBody(ctx context.Context) bool { return b.c.notices.showBody(ctx) }

func (b NoticesBinding) SetShowBody(ctx context.Context, on bool) error {
	raw, _ := json.Marshal(on)
	return b.c.DB.PutSetting(ctx, settingShowBody, raw)
}

// NoticeSettings 是设置 · 通知的四个开关。
type NoticeSettings struct {
	HRReply        bool `json:"hr_reply"`
	ContactRequest bool `json:"contact_request"`
	Reminder       bool `json:"reminder"`
	TrayDot        bool `json:"tray_dot"`
}

func (b NoticesBinding) Settings(ctx context.Context) NoticeSettings {
	return NoticeSettings{
		HRReply:        b.c.notices.enabled(ctx, "notify.hr_reply"),
		ContactRequest: b.c.notices.enabled(ctx, "notify.contact_request"),
		Reminder:       b.c.notices.enabled(ctx, "notify.reminder"),
		TrayDot:        b.c.notices.enabled(ctx, settingTrayDot),
	}
}

// SetEnabled 改一个开关：kind 是 hr_reply、contact_request、reminder 或 tray_dot。关掉托盘红点时顺手熄灭现在亮着的点。
func (b NoticesBinding) SetEnabled(ctx context.Context, kind string, on bool) error {
	key := settingTrayDot
	if kind != "tray_dot" {
		found := false
		for _, k := range noticeKinds {
			found = found || k == kind
		}
		if !found {
			return fmt.Errorf("没有「%s」这类通知", kind)
		}
		key = "notify." + kind
	}
	raw, _ := json.Marshal(on)
	if err := b.c.DB.PutSetting(ctx, key, raw); err != nil {
		return err
	}
	if kind == "tray_dot" && !on {
		b.c.notices.setUnread(false)
	}
	return nil
}
