package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"cv/internal/applog"
	"cv/internal/llm/redact"
	"cv/internal/store"
)

type appLogHandler struct {
	log            *applog.Logger
	module, prefix string
	attrs          []slog.Attr
}

func (h appLogHandler) Enabled(context.Context, slog.Level) bool { return true }

func (h appLogHandler) WithGroup(name string) slog.Handler {
	if name != "" {
		h.prefix += name + "."
	}
	return h
}

func (h appLogHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	h.attrs = slices.Clone(h.attrs)
	for _, a := range attrs {
		h.attrs = appendLogAttr(h.attrs, h.prefix, a)
	}
	return h
}

func appendLogAttr(out []slog.Attr, prefix string, a slog.Attr) []slog.Attr {
	a.Value = a.Value.Resolve()
	if a.Equal(slog.Attr{}) {
		return out
	}
	if a.Value.Kind() == slog.KindGroup {
		if a.Key != "" {
			prefix += a.Key + "."
		}
		for _, child := range a.Value.Group() {
			out = appendLogAttr(out, prefix, child)
		}
		return out
	}
	a.Key = prefix + a.Key
	return append(out, a)
}

func (h appLogHandler) Handle(ctx context.Context, r slog.Record) error {
	trace, msg := h.record(r)
	return h.log.Log(ctx, trace, r.Level, msg)
}

func (h appLogHandler) record(r slog.Record) (string, string) {
	attrs := slices.Clone(h.attrs)
	r.Attrs(func(a slog.Attr) bool { attrs = appendLogAttr(attrs, h.prefix, a); return true })
	trace := h.module
	var msg strings.Builder
	msg.WriteString(r.Message)
	for _, a := range attrs {
		if a.Key == "trace_id" {
			if v := strings.TrimSpace(a.Value.String()); v != "" {
				trace = v
			}
			continue
		}
		msg.WriteByte(' ')
		msg.WriteString(a.String())
	}
	return trace, msg.String()
}

func openLog(ctx context.Context, db *store.DB, registry redact.Registry) (*applog.Logger, func(), error) {
	var current atomic.Pointer[func(string) string]
	var mu sync.Mutex
	var lastSetting string
	var valid bool
	reload := func(registryChanged bool) {
		mu.Lock()
		defer mu.Unlock()
		raw, err := db.GetSetting(ctx, "models.redact_names")
		if errors.Is(err, sql.ErrNoRows) {
			err = nil
		}
		if err == nil && !registryChanged && valid && string(raw) == lastSetting {
			return
		}
		var names []string
		if err == nil && len(raw) > 0 {
			err = json.Unmarshal(raw, &names)
		}
		var mask func(string) string
		if err == nil {
			mask, err = redact.NewLogMasker(ctx, registry, redact.Options{Organizations: names, Schools: names})
		}
		if err != nil {
			// 新登记值可能尚未读出，此时整行遮盖。
			mask = func(string) string { return "[脱敏失败]" }
			valid = false
		} else {
			lastSetting = string(raw)
			valid = true
		}
		current.Store(&mask)
	}
	off := db.Subscribe(func(c store.Change) {
		if c.Table == "registry_fields" || c.Table == "settings" {
			reload(c.Table == "registry_fields")
		}
	})
	reload(true)
	l, err := applog.New(db.Layout.Logs, func(s string) string { return (*current.Load())(s) }, time.Now)
	if err != nil {
		off()
		return nil, nil, err
	}
	return l, off, nil
}
