package tasks

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"syscall"
	"time"

	"cv/internal/browser"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const (
	SettingPlatformIntervals = "tasks.platform_intervals"
	defaultIntervals         = `{"boss":"3s","*":"1s"}`
	probeEvery               = time.Minute
)

var (
	_ browser.Gate    = (*Queue)(nil)
	_ browser.Yielder = (*Queue)(nil)
)

type turnKind int

const (
	backgroundAction turnKind = iota
	foregroundAction
	taskStart
)

// Wait 在后台页面动作前调用。前后台工具操作共用每个平台的动作间隔。
func (q *Queue) Wait(ctx context.Context, platform string) error {
	return q.waitTurn(ctx, platform, backgroundAction, true)
}

// WaitForeground 在前台工具操作前调用，后台让出和暂停不限制用户操作。
func (q *Queue) WaitForeground(ctx context.Context, platform string) error {
	return q.waitTurn(ctx, platform, foregroundAction, true)
}

type foregroundGate struct{ queue *Queue }

func (g foregroundGate) Wait(ctx context.Context, platform string) error {
	return g.queue.WaitForeground(ctx, platform)
}

func (q *Queue) ForegroundGate() browser.Gate { return foregroundGate{queue: q} }

func (q *Queue) Yield(platform string, d time.Duration) {
	platform = platformName(platform)
	if platform == "" || d <= 0 {
		return
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	until := q.now().Add(d)
	if until.After(q.yieldUntil[platform]) {
		q.yieldUntil[platform] = until
		q.signalGateLocked()
	}
}

// SetPlatformInterval 临时覆盖这个平台的任务和页面动作间隔。
func (q *Queue) SetPlatformInterval(platform string, interval time.Duration) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.intervals[platformName(platform)] = max(interval, 0)
	q.signalGateLocked()
}

func (q *Queue) signalGateLocked() {
	q.wakeScheduler()
	close(q.gateChanged)
	q.gateChanged = make(chan struct{})
}

func (q *Queue) wakeGate() {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.signalGateLocked()
}

func (q *Queue) waitTurn(ctx context.Context, platform string, kind turnKind, network bool) error {
	platform = platformName(platform)
	background := kind != foregroundAction
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		q.mu.Lock()
		changed, offline := q.gateChanged, q.offline
		q.mu.Unlock()
		if background {
			paused, err := q.gatePaused(ctx, platform)
			if err != nil {
				return err
			}
			if paused {
				return browser.ErrPaused
			}
		}
		if network && offline {
			return browser.ErrOffline
		}
		if platform == "" {
			return nil
		}
		interval, err := q.platformInterval(ctx, platform)
		if err != nil {
			return err
		}
		q.mu.Lock()
		if changed != q.gateChanged {
			q.mu.Unlock()
			continue
		}
		if override, ok := q.intervals[platform]; ok {
			interval = override
		}
		now := q.now()
		last := q.lastAction
		if kind == taskStart {
			last = q.lastTask
		}
		ready := last[platform].Add(interval)
		if background && q.yieldUntil[platform].After(ready) {
			ready = q.yieldUntil[platform]
		}
		if !ready.After(now) {
			if err := ctx.Err(); err != nil {
				q.mu.Unlock()
				return err
			}
			last[platform] = now
			q.mu.Unlock()
			return nil
		}
		q.mu.Unlock()

		timer := time.NewTimer(ready.Sub(now))
		select {
		case <-ctx.Done():
		case <-changed:
		case <-timer.C:
		}
		timer.Stop()
	}
}

func (q *Queue) ensurePlatformIntervals(ctx context.Context) error {
	q.mu.Lock()
	initialized := q.intervalsSet
	q.mu.Unlock()
	if initialized {
		return nil
	}
	_, err := q.db.GetSetting(ctx, SettingPlatformIntervals)
	if errors.Is(err, sql.ErrNoRows) {
		err = q.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
			n, err := sqlitegen.New(tx).InitTaskIntervals(ctx, sqlitegen.InitTaskIntervalsParams{
				Value: defaultIntervals, NowMs: q.now().UnixMilli(),
			})
			if n != 0 {
				return []store.Change{{Table: "settings"}}, err
			}
			return nil, err
		})
	}
	if err == nil {
		q.mu.Lock()
		q.intervalsSet = true
		q.mu.Unlock()
	}
	return err
}

func (q *Queue) platformInterval(ctx context.Context, platform string) (time.Duration, error) {
	if err := q.ensurePlatformIntervals(ctx); err != nil {
		return 0, err
	}
	raw, err := q.db.GetSetting(ctx, SettingPlatformIntervals)
	if err != nil {
		return 0, err
	}
	var intervals map[string]string
	if err := json.Unmarshal(raw, &intervals); err != nil {
		return 0, fmt.Errorf("读取平台限频设置：%w", err)
	}
	value, ok := intervals[platform]
	if !ok {
		if fallback, ok := intervals["*"]; ok {
			value = fallback
		} else if platform == "boss" {
			value = "3s"
		} else {
			value = "1s"
		}
	}
	interval, err := time.ParseDuration(value)
	if err != nil || interval < 0 {
		return 0, errors.New("平台限频间隔无效")
	}
	return interval, nil
}

func isNetworkError(err error) bool {
	var netError net.Error
	return errors.As(err, &netError) || errors.Is(err, syscall.ECONNREFUSED) ||
		errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF)
}

func (q *Queue) needsNetwork(kind string) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.handlers[kind].options.Network
}

func (q *Queue) offlineKinds() []string {
	q.mu.Lock()
	defer q.mu.Unlock()
	var kinds []string
	if q.offline {
		for kind, registered := range q.handlers {
			if registered.options.Network {
				kinds = append(kinds, kind)
			}
		}
	}
	return kinds
}

func (q *Queue) markOffline() {
	q.mu.Lock()
	if q.offline {
		q.mu.Unlock()
		return
	}
	q.offline = true
	q.nextProbe = q.now().Add(probeEvery)
	q.signalGateLocked()
	q.mu.Unlock()
	q.notifyStatus()
}

func (q *Queue) checkNetwork(ctx context.Context, now time.Time) {
	q.mu.Lock()
	if !q.offline || q.probing || now.Before(q.nextProbe) {
		q.mu.Unlock()
		return
	}
	q.probing = true
	q.mu.Unlock()

	online := q.probe(ctx) && ctx.Err() == nil
	q.mu.Lock()
	q.probing = false
	q.nextProbe = q.now().Add(probeEvery)
	if online {
		q.offline = false
		q.signalGateLocked()
	}
	q.mu.Unlock()
	if online {
		q.notifyStatus()
	}
}

func probeNetwork(ctx context.Context) bool {
	dialer := net.Dialer{Timeout: 2 * time.Second}
	for _, address := range []string{"captive.apple.com:80", "www.baidu.com:443"} {
		conn, err := dialer.DialContext(ctx, "tcp", address)
		if err == nil {
			_ = conn.Close()
			return true
		}
	}
	return false
}
