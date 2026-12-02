package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/egoist/mygo"

	"cv/internal/tasks"
)

// backgroundStatus：后台状态变了（离线、暂停、在跑什么），发给所有 App 自己的页面和菜单栏（BRW-08、12）。
var backgroundStatus = mygo.NewEvent[tasks.Status]("background:status")

// Background 给界面读后台状态、一键暂停（侧栏「离线」、菜单栏）。
type Background struct{ queue *tasks.Queue }

func (b Background) Status(ctx context.Context) (tasks.Status, error) {
	if b.queue == nil {
		return tasks.Status{}, errors.New("后台任务尚未启动")
	}
	return b.queue.Status(ctx)
}

func (b Background) SetPausedAll(ctx context.Context, paused bool) error {
	if b.queue == nil {
		return errors.New("后台任务尚未启动")
	}
	return b.queue.SetPausedAll(ctx, paused)
}

// watchBackground 把队列状态的变化转成界面事件，并刷新菜单栏；菜单栏最上面列在跑和被暂停的任务。
func (c *core) watchBackground() (off func()) {
	c.workers.Go(c.maintainStore)
	return c.Queue.OnStatus(func() {
		status, err := c.Queue.Status(context.Background())
		if err == nil {
			_ = backgroundStatus.Broadcast(status)
		}
		c.scheduleTrayRefresh()
	})
}

func (c *core) maintainStore() {
	// 让出启动阶段；队列占用时过几分钟再看，维护完成后一天检查一次。
	timer := time.NewTimer(time.Minute)
	defer timer.Stop()
	for {
		select {
		case <-c.ctx.Done():
			return
		case <-timer.C:
			finished, err := c.DB.Maintain(c.ctx)
			delay := 24 * time.Hour
			if err != nil && c.ctx.Err() == nil {
				_ = c.Log.Log(c.ctx, "store", slog.LevelWarn, "数据库维护失败："+err.Error())
			} else if !finished {
				delay = 10 * time.Minute
			}
			timer.Reset(delay)
		}
	}
}

func taskLine(t tasks.TaskStatus) string {
	if t.Progress == "" {
		return t.KindLabel
	}
	return fmt.Sprintf("%s · %s", t.KindLabel, t.Progress)
}

func (c *core) trayLines(ctx context.Context) []string {
	status, err := c.Queue.Status(ctx)
	if err != nil {
		return nil
	}
	var lines []string
	for _, t := range status.Running {
		lines = append(lines, taskLine(t))
	}
	for _, p := range status.PausedPlatforms {
		for _, t := range p.Tasks {
			lines = append(lines, taskLine(t)+" · 已暂停")
		}
	}
	if status.Offline {
		lines = append(lines, "离线，联网任务已暂停")
	}
	return lines
}

func (c *core) trayPause(ctx context.Context) (bool, func()) {
	status, _ := c.Queue.Status(ctx)
	return status.PausedAll, func() {
		if err := c.Queue.SetPausedAll(context.Background(), !status.PausedAll); err != nil {
			logf("暂停全部后台任务：%v", err)
		}
	}
}
