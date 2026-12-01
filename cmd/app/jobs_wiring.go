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
	"cv/internal/web"
)

// checkLater 把岗位库的过期检查转给采集：岗位库先建，采集后建（采集入库要用岗位库）。
type checkLater struct{ c *core }

func (l checkLater) Check(ctx context.Context, job jobs.JobRef) (jobs.CheckState, error) {
	if l.c.Collect == nil {
		return jobs.CheckUnreachable, errors.New("采集尚未就绪")
	}
	return l.c.Collect.Check(ctx, job)
}

// openHidden 借浏览器宿主开后台页面：宿主管着同时开着的网页上限和各站的会话。
func (c *core) openHidden(ctx context.Context, kind browser.SessionKind, address string, _ bool) (browser.Page, func(), error) {
	if c.Browser == nil {
		return nil, nil, errors.New("浏览器尚未就绪，请稍后再试")
	}
	return c.Browser.OpenHidden(ctx, kind, address)
}

// 自检（demo-check、lab-check）时放行本机的测试站点，搜索也换成进程里的假服务。
func checkMode() bool { return labCheckDir != "" || demoCheckDir != "" }

func webOptions() web.Options {
	return web.Options{TestMode: checkMode(), AnySearchURL: demoSearch.anysearch, DeepSeekURL: demoSearch.deepseek}
}

func demoBOSSSearchURL() string { return demoSearch.boss }

// demoSearch 由 demo-check 在 openCore 之前填好（假搜索服务和测试站点的地址）；平时都是空的，用正式地址。
var demoSearch struct{ anysearch, deepseek, boss string }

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
