package applog

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type Logger struct {
	dir  string
	mask func(string) string
	now  func() time.Time

	mu  sync.Mutex
	day string
}

func New(dir string, mask func(string) string, now func() time.Time) (*Logger, error) {
	if dir == "" || mask == nil {
		return nil, errors.New("日志需要目录和脱敏函数")
	}
	if now == nil {
		now = time.Now
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	logger := &Logger{dir: dir, mask: mask, now: now}
	if err := logger.rotate(now()); err != nil {
		return nil, err
	}
	return logger, nil
}

// Log 只接受诊断文字，避免自由属性直接带入配置、令牌或登记字段。
func (l *Logger) Log(ctx context.Context, traceID string, level slog.Level, message string) error {
	if strings.TrimSpace(traceID) == "" {
		return errors.New("日志缺少追踪编号")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now()
	if err := l.rotate(now); err != nil {
		return err
	}
	file, err := os.OpenFile(filepath.Join(l.dir, l.day+".jsonl"), os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0600)
	if err != nil {
		return err
	}
	if err := file.Chmod(0600); err != nil {
		return errors.Join(err, file.Close())
	}
	record := slog.NewRecord(now, level, l.mask(message), 0)
	record.AddAttrs(slog.String("trace_id", l.mask(traceID)))
	err = slog.NewJSONHandler(file, nil).Handle(ctx, record)
	return errors.Join(err, file.Close())
}

const dayFormat = "2006-01-02"

func (l *Logger) rotate(now time.Time) error {
	day := now.Format(dayFormat)
	if l.day == day {
		return nil
	}
	cutoff := now.AddDate(0, 0, -13).Format(dayFormat)
	entries, err := os.ReadDir(l.dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		stamp, ok := strings.CutSuffix(entry.Name(), ".jsonl")
		if !entry.Type().IsRegular() || !ok || stamp >= cutoff {
			continue
		}
		if _, err := time.Parse(dayFormat, stamp); err == nil {
			if err := os.Remove(filepath.Join(l.dir, entry.Name())); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
		}
	}
	l.day = day
	return nil
}

// ByTrace 只从本地已打码的日志读取，按日期顺序返回该任务的记录。
func (l *Logger) ByTrace(ctx context.Context, trace string) ([]json.RawMessage, error) {
	entries, err := os.ReadDir(l.dir)
	if err != nil {
		return nil, err
	}
	trace = l.mask(trace)
	records := []json.RawMessage{}
	for _, entry := range entries {
		day, ok := strings.CutSuffix(entry.Name(), ".jsonl")
		if !entry.Type().IsRegular() || !ok {
			continue
		}
		if _, err := time.Parse(dayFormat, day); err != nil {
			continue
		}
		f, err := os.Open(filepath.Join(l.dir, entry.Name()))
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		reader := bufio.NewReader(f)
		for ctx.Err() == nil {
			line, err := reader.ReadBytes('\n')
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				f.Close()
				return nil, err
			}
			var row struct {
				TraceID string `json:"trace_id"`
			}
			if json.Unmarshal(line, &row) == nil && row.TraceID == trace {
				records = append(records, json.RawMessage(line))
			}
		}
		f.Close()
		if err := ctx.Err(); err != nil {
			return nil, err
		}
	}
	return records, nil
}
