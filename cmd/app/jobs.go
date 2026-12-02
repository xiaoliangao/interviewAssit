package main

import (
	"context"
	"errors"
	"path/filepath"
	"strconv"

	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/browser/collect"
	"cv/internal/jobs"
	"cv/internal/rank"
	"cv/internal/web"

	"github.com/egoist/mygo"
)

// JobsBinding 给岗位页和设置 ·「岗位与打分」用（第 8 步 J、R、S）。列表和详情读当前求职方向的最新分数。
type JobsBinding struct{ c *core }

// JobDetail 是岗位详情：岗位库的 JobView 加上打分的维度名和引用要点的标题。
type JobDetail struct {
	jobs.JobView
	Labels      map[string]string `json:"labels"`
	ClaimTitles map[string]string `json:"claim_titles"`
}

func (b JobsBinding) List(ctx context.Context, filter jobs.Filter) ([]jobs.Group, error) {
	if filter.TargetID == 0 {
		filter.TargetID, _ = b.c.Profile.CurrentTarget(ctx)
	}
	return b.c.Jobs.List(ctx, filter)
}

func (b JobsBinding) Get(ctx context.Context, id int64) (JobDetail, error) {
	view, err := b.c.Jobs.Get(ctx, id)
	if err != nil {
		return JobDetail{}, err
	}
	detail := JobDetail{JobView: view, Labels: map[string]string{}, ClaimTitles: map[string]string{}}
	for _, defs := range [][]jobs.DimensionDef{jobs.ResumeDimensions, jobs.TargetDimensions} {
		for _, d := range defs {
			detail.Labels[d.Key] = d.Label
		}
	}
	if view.TargetID != 0 && view.ScoreDetail != nil {
		if explained, err := b.c.Rank.Explain(ctx, id, view.TargetID); err == nil {
			detail.ClaimTitles = explained.ClaimTitles
		}
	}
	return detail, nil
}

func (b JobsBinding) Touch(ctx context.Context, id int64) error   { return b.c.Jobs.Touch(ctx, id) }
func (b JobsBinding) Star(ctx context.Context, id int64) error    { return b.c.Jobs.StarJob(ctx, id) }
func (b JobsBinding) Unstar(ctx context.Context, id int64) error  { return b.c.Jobs.UnstarJob(ctx, id) }
func (b JobsBinding) Dismiss(ctx context.Context, id int64) error { return b.c.Jobs.Dismiss(ctx, id) }
func (b JobsBinding) Restore(ctx context.Context, id int64) error { return b.c.Jobs.Restore(ctx, id) }

func (b JobsBinding) StarCompany(ctx context.Context, id int64) error {
	return b.c.Jobs.StarCompany(ctx, id)
}

func (b JobsBinding) UnstarCompany(ctx context.Context, id int64) error {
	return b.c.Jobs.UnstarCompany(ctx, id)
}

// Rescore 按当前方向同步重打一次（新增一行，留历史）。
func (b JobsBinding) Rescore(ctx context.Context, id int64) error {
	target, err := b.c.Profile.CurrentTarget(ctx)
	if err != nil {
		return err
	}
	if target == 0 {
		return errors.New("请先在资料 · 目标里设好求职方向")
	}
	return b.c.Rank.Score(ctx, []int64{id}, target)
}

// AddEval 把你纠正后的分数连同当时的输入和模型输出存进评测集（JOB-21），返回已存条数。
func (b JobsBinding) AddEval(ctx context.Context, input rank.EvalInput) (rank.EvalStatus, error) {
	if _, err := b.c.Rank.AddEval(ctx, input); err != nil {
		return rank.EvalStatus{}, err
	}
	return b.c.Rank.Evals(ctx, "rank")
}

// OpenSource 在 App 的浏览器窗口里打开岗位原网页：BOSS 用 BOSS 的会话，网申系统和官网用「官网与网申」的会话。
func (b JobsBinding) OpenSource(ctx context.Context, address string) error {
	if b.c.Browser == nil {
		return errors.New("浏览器尚未就绪")
	}
	session := browser.SessionJobs
	if boss.LooksLikeJob(address) || browser.PlatformOf(address) == jobs.PlatformBOSS {
		session = browser.SessionBoss
	}
	return b.c.Browser.OpenURL(session, address)
}

// ImportCSV 选一个 CSV 导入岗位（JOB-19）；取消选择时返回空结果。
func (b JobsBinding) ImportCSV(ctx context.Context) (*jobs.ImportResult, error) {
	paths, err := chooseFiles(ctx, "导入岗位", false, []mygo.FileFilter{{Name: "CSV", Extensions: []string{"csv"}}})
	if err != nil || len(paths) == 0 {
		return nil, err
	}
	result, err := b.c.Jobs.ImportCSV(ctx, filepath.Clean(paths[0]))
	if err != nil {
		return nil, err
	}
	return &result, nil
}

// ---- 设置 ·「岗位与打分」----

type CollectSettings struct {
	ScheduleEnabled bool          `json:"schedule_enabled"`
	ScheduleTime    string        `json:"schedule_time"`
	Schedule        jobs.Schedule `json:"schedule"`
	DailyJobs       int           `json:"daily_jobs"`
	Queries         []boss.Query  `json:"queries"`
}

func (b JobsBinding) CollectSettings(ctx context.Context) (CollectSettings, error) {
	var out CollectSettings
	var err error
	if out.Schedule, err = b.c.Jobs.CollectSchedule(ctx); err != nil {
		return out, err
	}
	out.ScheduleEnabled, out.ScheduleTime = out.Schedule.Enabled, out.Schedule.Time
	if out.DailyJobs, err = b.c.Collect.DailyJobs(ctx); err != nil {
		return out, err
	}
	out.Queries, err = b.c.Collect.Queries(ctx)
	return out, err
}

func (b JobsBinding) SetCollectSchedule(ctx context.Context, input jobs.CollectScheduleInput) error {
	return b.c.Jobs.SetCollectSchedule(ctx, input)
}

func (b JobsBinding) SetCollectTime(ctx context.Context, at string) error {
	return b.c.Jobs.SetCollectTime(ctx, at)
}

func (b JobsBinding) DailyJobs(ctx context.Context) (int, error) { return b.c.Collect.DailyJobs(ctx) }

func (b JobsBinding) SetDailyJobs(ctx context.Context, n int) error {
	return b.c.Collect.SetDailyJobs(ctx, n)
}

func (b JobsBinding) SetQueries(ctx context.Context, queries []boss.Query) error {
	return b.c.Collect.SetQueries(ctx, queries)
}

func (b JobsBinding) CollectNow(ctx context.Context) (int64, error) { return b.c.Jobs.CollectNow(ctx) }

// CareerSite 是采集清单里的一家校招官网（collect.Site）。换个名字：生成的前端类型里 Site 已是浏览器窗口的站点。
type CareerSite struct{ collect.Site }

func (b JobsBinding) Sites(ctx context.Context) ([]CareerSite, error) {
	sites, err := b.c.Collect.Sites(ctx)
	out := make([]CareerSite, len(sites))
	for i, s := range sites {
		out[i] = CareerSite{s}
	}
	return out, err
}

func (b JobsBinding) AddSite(ctx context.Context, site CareerSite) error {
	return b.c.Collect.AddSite(ctx, site.Site)
}

func (b JobsBinding) RemoveSite(ctx context.Context, address string) error {
	return b.c.Collect.RemoveSite(ctx, address)
}

// Weights 返回维度表和当前权重（缺的按 1）；改了由打分排重算（JOB-16）。
type WeightSettings struct {
	Resume  []jobs.DimensionDef `json:"resume"`
	Target  []jobs.DimensionDef `json:"target"`
	Weights jobs.Weights        `json:"weights"`
}

func (b JobsBinding) Weights(ctx context.Context) (WeightSettings, error) {
	w, err := b.c.Rank.Weights(ctx)
	return WeightSettings{Resume: jobs.ResumeDimensions, Target: jobs.TargetDimensions, Weights: w}, err
}

func (b JobsBinding) SetWeights(ctx context.Context, weights jobs.Weights) error {
	return b.c.Rank.SetWeights(ctx, weights)
}

// WebBinding 给设置 · 模型里的「搜索」和助手回答里的引用用（第 8 步 W；11-30 从「联网与工具」挪进模型）。
type WebBinding struct{ c *core }

func (b WebBinding) Status(ctx context.Context) (web.WebStatus, error) { return b.c.Web.Status(ctx) }

func (b WebBinding) SetAnySearchKey(ctx context.Context, key string) error {
	return b.c.Web.SetAnySearchKey(ctx, key)
}

// SetSearchFallback 选搜索的备用：DeepSeek 官方，或通过 OpenRouter（借服务商里 OpenRouter 的 key）。
func (b WebBinding) SetSearchFallback(ctx context.Context, via string) error {
	return b.c.Web.SetFallback(ctx, via)
}

func (b WebBinding) ClearAnySearchKey(ctx context.Context) error {
	return b.c.Web.ClearAnySearchKey(ctx)
}

func (b WebBinding) Citation(ctx context.Context, id int64) (web.Citation, error) {
	return b.c.Web.Citation(ctx, id)
}

// officialPages 是设置里 ⓘ 小提示末尾的官方页面（DESIGN.md「小提示卡片」），只开这里列出的地址。
var officialPages = map[string]string{
	"anysearch": "https://www.anysearch.com/docs/mcp-install",
	// 设置 · 关于（APP-37）：四套简历模板版式参照的仓库、定制简历做法说明的来源
	"tpl.twocol":   "https://github.com/dyweb/Deedy-Resume-for-Chinese",
	"tpl.modern":   "https://github.com/geekplux/cv_resume",
	"tpl.classic":  "https://github.com/hijiangtao/resume",
	"tpl.timeline": "https://github.com/liweitianux/resume",
	"skill.resume": "https://github.com/korey2028-prog/resume-claim-guard",
	// 设置 · 隐私 · 邮箱（PRG-01）：开启 IMAP、拿授权码或应用专用密码
	"mail.qq":      "https://mail.qq.com/",
	"mail.163":     "https://help.mail.163.com/",
	"mail.gmail":   "https://support.google.com/accounts/answer/185833?hl=zh-Hans",
	"github.token": "https://github.com/settings/personal-access-tokens/new",
	// 设置 · 模型 · Jev（ADJ-01）：TypeSafe 控制台的密钥页
	"jev.api_key": "https://console.typesafe.ai/keys",
	// 设置 · 模型 · 百炼语音：北京地域的 API Key 页（实时语音只开在北京）
	"bailian.api_key": "https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key",
}

// OpenOfficialPage 用系统浏览器打开小提示里的官方页面。
func (b WebBinding) OpenOfficialPage(_ context.Context, key string) error {
	address, ok := officialPages[key]
	if !ok {
		return errors.New("没有这个页面")
	}
	return mygo.Shell.OpenExternal(address)
}

// ---- 浏览器窗口：「收进岗位库」（JOB-20）----

// PageIsJob 判断浏览器窗口当前页是不是岗位详情：先看地址（网申系统、BOSS 详情），认不出再读页面里的 JobPosting。
func (b JobsBinding) PageIsJob(ctx context.Context) (bool, error) {
	if b.c.Browser == nil {
		return false, nil
	}
	if collect.LooksLikeJob(b.c.Browser.State().URL) {
		return true, nil
	}
	page := b.c.Browser.ActivePage()
	if page == nil {
		return false, nil
	}
	return b.c.Collect.CurrentPageLooksLikeJob(ctx, page)
}

// SaveCurrentPage 读当前页的岗位并收进岗位库（只读页面，不点任何按钮），返回岗位编号。新加的会自动打分。
func (b JobsBinding) SaveCurrentPage(ctx context.Context) (int64, error) {
	if b.c.Browser == nil {
		return 0, errors.New("浏览器尚未就绪")
	}
	page := b.c.Browser.ActivePage()
	if page == nil {
		return 0, errors.New("没有打开的页面")
	}
	posting, err := b.c.Collect.ReadPosting(ctx, page)
	if err != nil {
		return 0, err
	}
	posting.Source, posting.SourceRef = jobs.FromBrowser, page.URL()
	result, err := b.c.Jobs.Upsert(ctx, []jobs.Posting{posting})
	if err != nil {
		return 0, err
	}
	for _, ids := range [][]int64{result.Added, result.Updated, result.Unchanged} {
		if len(ids) > 0 {
			return ids[0], nil
		}
	}
	return 0, errors.New("没有读到岗位")
}

// ShowJob 在主窗口打开这个岗位（浏览器窗口里点「已收进」时用）。
func (b JobsBinding) ShowJob(_ context.Context, id int64) error {
	mygo.RunOnMain(func() { b.c.shell.openMainWindow("/jobs/" + strconv.FormatInt(id, 10)) })
	return nil
}
