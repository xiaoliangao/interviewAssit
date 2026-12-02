package sentlog

import (
	"context"
	"net/http/httptrace"
	"sync"

	"cv/internal/llm/redact"
)

// Attempt 先保存已发送的内容，应答后给同一条记录补用量。进程中途退出也能看到已经外发了什么。
type Attempt struct {
	log     *Log
	record  SentRecord
	mu      sync.Mutex
	started bool
	ticket  ticket
	err     error
}

func (l *Log) Track(record SentRecord) *Attempt { return &Attempt{log: l, record: record} }

func (a *Attempt) Trace(ctx context.Context) context.Context {
	if a.log == nil {
		return ctx
	}
	return httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{
		WroteRequest: func(info httptrace.WroteRequestInfo) {
			if info.Err == nil {
				a.Start()
			}
		},
		GotFirstResponseByte: a.Start,
	})
}

func (a *Attempt) Start() {
	if a.log == nil {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.started {
		return
	}
	a.started = true
	a.record.Replacements = 0
	for _, part := range a.record.Parts {
		a.record.Replacements += redact.CountPlaceholders(part.Text)
	}
	a.ticket, a.err = a.log.start(a.record)
	a.record = SentRecord{}
}

func (a *Attempt) Finish(input, output *int64) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if !a.started || a.err != nil || input == nil && output == nil {
		return a.err
	}
	return a.log.finish(a.ticket, usage{input, output})
}
