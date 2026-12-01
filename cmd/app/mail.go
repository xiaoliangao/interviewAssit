package main

// 设置 · 连接 · 邮箱（PRG-01，原型 r6/settings-github）：IMAP 加授权码。授权码只进 secrets.json，
// 这里不记参数、不写日志；出错原因由收信服务给出，能直接显示。

import (
	"context"
	"errors"

	"cv/internal/inbound"
)

type MailBinding struct{ c *core }

func (b MailBinding) service() (*inbound.Service, error) {
	if b.c.Inbound == nil {
		return nil, errors.New("收信服务尚未就绪")
	}
	return b.c.Inbound, nil
}

func (b MailBinding) List(ctx context.Context) ([]inbound.Account, error) {
	s, err := b.service()
	if err != nil {
		return nil, err
	}
	out, err := s.ListAccounts(ctx)
	if out == nil {
		out = []inbound.Account{}
	}
	return out, err
}

func (b MailBinding) Add(ctx context.Context, in inbound.AccountInput) (inbound.Account, error) {
	s, err := b.service()
	if err != nil {
		return inbound.Account{}, err
	}
	return s.AddAccount(ctx, in)
}

func (b MailBinding) Delete(ctx context.Context, id int64) error {
	s, err := b.service()
	if err != nil {
		return err
	}
	return s.DeleteAccount(ctx, id)
}

func (b MailBinding) CollectNow(ctx context.Context, id int64) (int64, error) {
	s, err := b.service()
	if err != nil {
		return 0, err
	}
	return s.CollectNow(ctx, id)
}
