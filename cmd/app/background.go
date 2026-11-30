package main

import (
	"context"
	"errors"
	"fmt"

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
func watchBackground(queue *tasks.Queue) (off func()) {
	trayLines = func(ctx context.Context) []string {
		status, err := queue.Status(ctx)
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
	trayPause = func(ctx context.Context) (bool, func()) {
		status, _ := queue.Status(ctx)
		return status.PausedAll, func() {
			if err := queue.SetPausedAll(context.Background(), !status.PausedAll); err != nil {
				logf("暂停全部后台任务：%v", err)
			}
		}
	}
	return queue.OnStatus(func() {
		status, err := queue.Status(context.Background())
		if err == nil {
			_ = backgroundStatus.Broadcast(status)
		}
		scheduleTrayRefresh()
	})
}

func taskLine(t tasks.TaskStatus) string {
	if t.Progress == "" {
		return t.KindLabel
	}
	return fmt.Sprintf("%s · %s", t.KindLabel, t.Progress)
}
