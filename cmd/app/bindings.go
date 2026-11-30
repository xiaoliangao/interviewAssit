package main

// 绑定给前端的服务。只露出界面要用的方法：直接绑定后端服务会把它所有导出方法都给了页面。

import (
	"context"

	"cv/internal/core/proposals"
)

// Inbox 是「待处理」页：确认卡片的列表和同意、拒绝（SHELL-03）。
type Inbox struct{ cards *proposals.Service }

func (i Inbox) List(ctx context.Context) ([]proposals.Proposal, error) {
	return i.cards.ListPending(ctx)
}

func (i Inbox) Get(ctx context.Context, id int64) (proposals.Proposal, error) {
	return i.cards.Get(ctx, id)
}

func (i Inbox) Approve(ctx context.Context, id int64, approval proposals.Approval) (proposals.Proposal, error) {
	return i.cards.Approve(ctx, id, approval)
}

func (i Inbox) Reject(ctx context.Context, id int64) (proposals.Proposal, error) {
	return i.cards.Reject(ctx, id)
}
