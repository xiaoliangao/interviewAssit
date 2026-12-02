package main

import (
	"context"
	"cv/internal/feeds"
)

type FeedsBinding struct{ c *core }

func (b FeedsBinding) Sources(ctx context.Context) ([]feeds.Source, error) {
	return b.c.Feeds.Sources(ctx)
}

func (b FeedsBinding) AddSource(ctx context.Context, url string) (feeds.Source, error) {
	return b.c.Feeds.AddSource(ctx, url)
}

func (b FeedsBinding) SetEnabled(ctx context.Context, id int64, on bool) error {
	return b.c.Feeds.SetEnabled(ctx, id, on)
}

func (b FeedsBinding) RemoveSource(ctx context.Context, id int64) error {
	return b.c.Feeds.RemoveSource(ctx, id)
}

func (b FeedsBinding) CheckNow(ctx context.Context) (int64, error) { return b.c.Feeds.CheckNow(ctx) }

func (b FeedsBinding) Posts(ctx context.Context, filter feeds.Filter) (feeds.Page, error) {
	return b.c.Feeds.Posts(ctx, filter)
}

func (b FeedsBinding) Facets(ctx context.Context) ([]feeds.Facet, error) {
	return b.c.Feeds.Facets(ctx)
}

func (b FeedsBinding) Post(ctx context.Context, id int64) (feeds.Post, error) {
	return b.c.Feeds.Post(ctx, id)
}

func (b FeedsBinding) Handle(ctx context.Context, id int64, actions feeds.Actions) error {
	return b.c.Feeds.Handle(ctx, id, actions)
}

func (b FeedsBinding) Dismiss(ctx context.Context, id int64) error { return b.c.Feeds.Dismiss(ctx, id) }
