package main

// 助手（internal/agent）给前端的方法和事件。

import (
	"context"
	"errors"

	"github.com/egoist/mygo"

	"cv/internal/agent"
)

var (
	agentSentence = mygo.NewEvent[agent.SentenceEvent]("agent:sentence") // 流式整句（已落库）
	agentItem     = mygo.NewEvent[agent.Item]("agent:item")              // 一条记录落库了
	agentStatus   = mygo.NewEvent[agent.Conversation]("agent:status")    // 对话状态变了
)

// publishAgent 把助手的事件转给主窗口；事件可能来自队列的工作线程。
func publishAgent(name string, payload any) {
	mainWindow.Lock()
	win := mainWindow.win
	mainWindow.Unlock()
	if win == nil {
		return
	}
	var err error
	switch name {
	case agent.EventSentence:
		err = emitAs(agentSentence, win, payload)
	case agent.EventItem:
		err = emitAs(agentItem, win, payload)
	case agent.EventStatus:
		err = emitAs(agentStatus, win, payload)
	default:
		err = errors.New("未知的助手事件：" + name)
	}
	if err != nil {
		logf("助手事件 %s 没发出去：%v", name, err)
	}
}

// Assistant 是助手面板用的方法；只露这几个，助手服务的其他导出方法不给页面。
type Assistant struct{ a *agent.Agent }

func (s Assistant) List(ctx context.Context) ([]agent.Conversation, error) { return s.a.List(ctx) }

func (s Assistant) Suggestions(ctx context.Context) ([]string, error) {
	return s.a.Suggestions(ctx)
}

func (s Assistant) Create(ctx context.Context, title string) (agent.Conversation, error) {
	return s.a.Create(ctx, title)
}

func (s Assistant) Delete(ctx context.Context, id int64) error {
	return s.a.Delete(ctx, id)
}

func (s Assistant) Show(ctx context.Context, id int64) (agent.ConversationView, error) {
	return s.a.Show(ctx, id)
}

func (s Assistant) Send(ctx context.Context, id int64, input agent.SendRequest) (agent.SendResult, error) {
	return s.a.Send(ctx, id, input)
}

func (s Assistant) Stop(ctx context.Context, id int64) (agent.StopResult, error) {
	return s.a.Stop(ctx, id)
}

func (s Assistant) Organize(ctx context.Context, id int64, focus string) (int64, error) {
	return s.a.Organize(ctx, id, focus)
}
