package main

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"cv/internal/browser"
	"cv/internal/jobs"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

// openHidden 借浏览器宿主开后台页面：宿主管着同时开着的网页上限和各站的会话。
func (c *core) openHidden(ctx context.Context, kind browser.SessionKind, address string, _ bool) (browser.Page, func(), error) {
	if c.Browser == nil {
		return nil, nil, errors.New("浏览器尚未就绪，请稍后再试")
	}
	return c.Browser.OpenHidden(ctx, kind, address)
}

// 自检（demo-check、lab-check）时放行本机的测试站点，搜索也换成进程里的假服务。
func checkMode() bool { return labCheckDir != "" || demoCheckDir != "" }

func disableAutoCollect(ctx context.Context, db *store.DB) error {
	return db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		row, err := q.ScheduleByKind(ctx, jobs.CollectTask)
		if err != nil {
			return nil, err
		}
		_, err = q.SetScheduleEnabled(ctx, sqlitegen.SetScheduleEnabledParams{Enabled: 0, NowMs: time.Now().UnixMilli(), ID: row.ID})
		return []store.Change{{Table: "schedules", ID: row.ID}}, err
	})
}
