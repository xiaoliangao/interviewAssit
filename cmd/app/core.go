package main

// 第 2 步数据层接进 App：密钥文件、数据库、任务队列、命令行用的本机通道；数据一变就通知界面刷新（DATA-09）。

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"

	"cv/internal/agent"
	"cv/internal/agent/compact"
	"cv/internal/applications"
	"cv/internal/applier"
	"cv/internal/applog"
	"cv/internal/browser"
	"cv/internal/browser/boss"
	"cv/internal/browser/collect"
	"cv/internal/browser/host"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/dashboard"
	"cv/internal/feeds"
	"cv/internal/github"
	"cv/internal/inbound"
	"cv/internal/intake"
	"cv/internal/interview"
	"cv/internal/ipc"
	"cv/internal/jev"
	"cv/internal/jobs"
	"cv/internal/library"
	"cv/internal/llm"
	"cv/internal/memory"
	"cv/internal/memory/ability"
	"cv/internal/memory/extract"
	"cv/internal/offers"
	"cv/internal/outreach"
	"cv/internal/outward"
	"cv/internal/profile"
	"cv/internal/profile/recommend"
	"cv/internal/progress"
	"cv/internal/rank"
	"cv/internal/resume"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/internal/tailor"
	"cv/internal/tasks"
	"cv/internal/web"
)

// dataChanged 告诉界面哪张表的哪条变了，界面按表名让对应的查询失效重取；id 为 0 表示整表。
var dataChanged = mygo.NewEvent[store.Change]("data:changed")

type core struct {
	shell   *appShell
	notices *notifier
	DB      *store.DB
	Secrets *secrets.File
	Sealer  *secrets.Sealer
	Queue   *tasks.Queue
	Outward *outward.Service
	Profile *profile.Service
	Intake  *intake.Service
	// 读 PDF 用 App 的隐藏页面（pdf.js），main 在 openCore 之后接上（setPDFReader）
	pdfReader atomic.Pointer[resume.ReadPDF]
	Browser   *host.Host // 浏览器宿主，main 里建（要在 MyGo 起来之后用）
	Log       *applog.Logger

	// 第 3、4 步：调用编排（所有模型调用的入口）、确认卡片
	Models    *llmcall.Service
	Cards     *proposals.Service
	Assistant *agent.Agent
	// 第 5 步：记忆库（资料 · 记忆页、助手的记忆工具、后台抽取共用）
	Memory *memory.Service
	Jev    *jev.Client
	// 第 8 步：岗位库（J）、打分（R）、采集（S，后台页面借浏览器宿主开）、联网（W）
	Feeds        *feeds.Service
	Jobs         *jobs.Service
	Rank         *rank.Service
	Collect      *collect.Service
	Web          *web.Service
	Tailor       *tailor.Service       // 第 9 步：简历版本、定制、预览、定稿
	Applications *applications.Service // 第 9 步：投递、快照、手动录入、自动化级别和额度
	Boss         *boss.Client          // 第 9 步：BOSS 聊天页（后台开）
	Outreach     *outreach.Service     // 第 9 步：BOSS 打招呼、发简历
	Applier      *applier.Service      // 第 9 步：网申助手（填到提交前）
	applyPages   applyPages            // 浏览器窗口里哪一页属于哪份网申
	// 第 10、11 步：收信（E）、进度识别（P）、面经与题库（K）
	Inbound  *inbound.Service
	Library  *library.Service
	Progress *progress.Service
	// O：Offer 对比与收尾、进度页；I：备面简报、模拟面试、复盘
	OfferService *offers.Service
	Dashboard    *dashboard.Service
	Interview    *interview.Service
	offLibrary   func()
	Ability      *ability.Service
	Recommend    *recommend.Service
	// 第 12 步：GitHub 仓库切要点、给数字找出处；自检时接假 GitHub 接口
	GitHub    *github.Service
	offGitHub func()

	ctx           context.Context
	workers       sync.WaitGroup
	closeDemoSite func()
	cancel        context.CancelFunc
	server        *ipc.Server
	unsubscribe   func()
	offLog        func()
}

func openCore(dataDir string, shell *appShell, search web.Options) (_ *core, err error) {
	ctx, cancel := context.WithCancel(context.Background())
	c := &core{ctx: ctx, cancel: cancel, shell: shell}
	defer func() {
		if err != nil {
			c.Close()
		}
	}()

	if c.Secrets, err = secrets.Open(dataDir); err != nil {
		return nil, err
	}
	key, err := c.Secrets.MasterKey()
	if err != nil {
		return nil, err
	}
	c.Sealer, err = secrets.NewSealer(key)
	clear(key)
	if err != nil {
		return nil, err
	}
	fault := faultFromEnv(checkMode())
	if c.DB, err = store.OpenWithFault(ctx, dataDir, string(fault), fault.hook()); err != nil {
		return nil, err
	}

	// 首次引导和设置变更后，后续日志同步使用新的打码规则。
	registry := c.DB.Registry(c.Sealer)
	c.Log, c.offLog, err = openLog(ctx, c.DB, registry)
	if err != nil {
		return nil, err
	}

	queue := tasks.New(c.DB, tasks.Options{Now: time.Now, Log: slog.New(appLogHandler{log: c.Log, module: "tasks"}), Fault: fault.taskHook()})
	if err = queue.RegisterBackup(ctx); err != nil {
		return nil, err
	}
	c.Queue = queue
	c.Cards = proposals.New(proposals.Deps{
		Log:   slog.New(appLogHandler{log: c.Log, module: "proposals"}),
		DB:    c.DB,
		Queue: queue,
	})
	// 记忆库：注册删除后的清理、每天的有效期检查，和记忆冲突卡片（同意时只能选一项）
	c.Memory = memory.New(memory.Deps{Fault: fault.taskHook(), DB: c.DB, Queue: queue, Proposals: c.Cards, Now: time.Now, Log: c.Log.Log})
	if err = c.Memory.RegisterTasks(ctx); err != nil {
		return nil, err
	}
	for kind, handler := range c.Memory.CardHandlers() {
		if err = c.Cards.Register(kind, handler); err != nil {
			return nil, err
		}
	}
	// 对外动作记账（第 6 步）：结果不明、平台验证、页面结构不符三种卡片；启动和每轮队列都会恢复没结果的动作
	c.Outward = outward.New(outward.Deps{Fault: fault.hook(), DB: c.DB, Queue: queue, Proposals: c.Cards, Log: c.Log.Log})
	for kind, handler := range c.Outward.CardHandlers() {
		if err = c.Cards.Register(kind, handler); err != nil {
			return nil, err
		}
	}
	// 资料库（第 7 步 R）：经历、目标、登记、附件；助手提的改求职目标卡片（change.target）
	c.Profile = profile.New(profile.Deps{DB: c.DB, Registry: registry, Now: time.Now})
	for kind, handler := range c.Profile.CardHandlers() {
		if err = c.Cards.Register(kind, handler); err != nil {
			return nil, err
		}
	}
	if c.Models, err = llmcall.New(llmcall.Deps{
		DB: c.DB, Secrets: c.Secrets, Sealer: c.Sealer,
		Proposals: c.Cards, Withdrawer: c.Cards, Queue: queue, Log: c.Log,
	}); err != nil {
		return nil, err
	}
	// 建档（第 7 步 I）：导入旧简历、贴文字 → 后台切分 → 草稿；原文件经资料库存进附件
	c.Intake = intake.New(intake.Deps{
		DB: c.DB, Registry: registry, Queue: queue, Caller: c.Models, ReadPDF: c.readPDF,
		SaveAttachment: func(ctx context.Context, path, kind, title string) (int64, error) {
			a, err := c.Profile.ImportAttachment(ctx, path, kind, title)
			return a.ID, err
		},
		Now: time.Now, Log: c.Log.Log,
	})
	c.Rank = rank.New(rank.Deps{
		DB: c.DB, Queue: queue, Caller: c.Models, Profile: c.Profile, Memory: c.Memory,
		Evals: c.DB.Layout.Evals, Now: time.Now, Log: c.Log,
	})
	c.Jobs = jobs.New(jobs.Deps{DB: c.DB, Queue: queue, Proposals: c.Cards, Now: time.Now, Log: c.Log})
	if err = c.Jobs.Register(); err != nil {
		return nil, err
	}
	if err = c.Jobs.EnsureSchedules(ctx); err != nil {
		return nil, err
	}
	if checkMode() {
		// 自检不开自动采集：首次启动会补跑当天已过点的采集，去读真实的校招官网和 BOSS
		if err = disableAutoCollect(ctx, c.DB); err != nil {
			return nil, err
		}
	}
	c.Collect = collect.New(collect.Deps{
		AfterManual: func(ctx context.Context) error { return c.Inbound.QueueBossCheck(ctx) },
		DB:          c.DB, Store: c.Jobs, Targets: c.Profile, Queue: queue, Caller: c.Models,
		Log:      slog.New(appLogHandler{log: c.Log, module: "collect"}),
		Sessions: shell.sessions, Open: c.openHidden, TestMode: checkMode(),
	})
	c.Jobs.SetChecker(c.Collect)
	if c.Web, err = web.New(web.Deps{
		DB: c.DB, Layout: c.DB.Layout, Secrets: c.Secrets, Caller: c.Models, Redactor: c.Models,
		Articles: c.Collect, Postings: c.Collect, Store: c.Jobs, Scorer: c.Rank,
		CurrentTarget: c.Profile.CurrentTarget, Now: time.Now, Log: c.Log.Log, Options: search,
	}); err != nil {
		return nil, err
	}
	c.Web.Register(queue)
	if err = c.openApply(ctx, queue); err != nil {
		return nil, err
	}
	if err = c.openFollowup(ctx, queue); err != nil {
		return nil, err
	}
	c.Feeds = feeds.New(feeds.Deps{DB: c.DB, Web: c.Web, Queue: queue, Cards: c.Cards, Collect: c.Collect, Agenda: c.Progress, Applications: c.Applications, Criteria: func(ctx context.Context) (feeds.Criteria, error) { return feeds.ProfileCriteria(ctx, c.Profile) }})
	if err = c.Feeds.Register(ctx, !checkMode()); err != nil {
		return nil, err
	}
	if c.Ability, err = ability.New(ability.Deps{
		DB: c.DB, Queue: queue, Caller: c.Models, Interview: c.Interview, Registry: registry,
	}); err != nil {
		return nil, err
	}
	if c.Recommend, err = recommend.New(recommend.Deps{
		DB: c.DB, Queue: queue, Abilities: c.Ability, Memory: c.Memory, Caller: c.Models,
		HasModel: func(ctx context.Context) (bool, error) {
			return c.Models.HasModelForTask(ctx, llm.TaskTargetRecommend)
		},
	}); err != nil {
		return nil, err
	}
	if err = c.openGitHub(queue); err != nil {
		return nil, err
	}
	// 后台记忆抽取：读对话用助手的 Transcript（只取当前分支上你说的话），写入交给记忆库裁决
	extractor, err := extract.New(extract.Deps{
		DB: c.DB, Queue: queue, Caller: c.Models, Store: c.Memory,
		Transcript: agent.Transcript(c.DB), Now: time.Now, Log: c.Log.Log,
	})
	if err != nil {
		return nil, err
	}
	extractor.Register()
	// 助手要在队列开跑之前建好：它往队列里注册 agent_turn 和任务完成的回调
	if c.Assistant, err = agent.New(agent.Deps{
		Fault: fault.taskHook(), Shielded: c.shielded,
		DB: c.DB, Queue: queue, Caller: c.Models,
		Compactor:            compact.New(c.Models, compact.Options{}),
		Proposals:            c.Cards,
		Publish:              shell.publishAgent,
		Log:                  c.Log.Log,
		Memory:               c.Memory,
		Extractor:            extractor,
		CurrentTarget:        c.Profile.CurrentTarget,
		HasMainModel:         c.Models.HasMainModel,
		Web:                  c.Web,
		JobScorer:            c.Rank,
		Applications:         c.Applications,
		EnqueueGreetingDraft: c.greetingDraft,
		Library:              c.Library,
		Ability:              c.Ability,
		Recommendations:      c.Recommend,
		Registry:             registry,
		ContextWindow:        c.Models.ContextWindow, // 服务商没报窗口时返回 0，按软上限压缩
		Direction:            c.direction,
	}); err != nil {
		return nil, err
	}
	c.Cards.SetDecided(c.Assistant.ProposalDecided)

	return c, nil
}

func (c *core) start() error {
	ctx := c.ctx
	if c.Browser == nil {
		return errors.New("后台服务需要浏览器宿主")
	}
	if c.pdfReader.Load() == nil {
		// 只影响导入 PDF（readPDF 会提示尚未就绪），其余功能照常启动
		logf("读 PDF 的隐藏页面没建成，导入简历暂不可用")
	}
	c.unsubscribe = c.DB.Subscribe(func(change store.Change) { _ = dataChanged.Broadcast(change) })
	c.workers.Go(func() { _ = c.Queue.Run(ctx) })
	c.workers.Go(func() { _ = c.Cards.Run(ctx) })
	c.workers.Go(func() { _ = c.Progress.Run(ctx) })
	c.workers.Go(func() { _ = c.Inbound.Run(ctx) })
	var err error
	if c.offLibrary, err = c.Library.StartDaily(ctx); err != nil {
		return err
	}

	methods := c.Assistant.IPCMethods()
	maps.Copy(methods, c.cliMethods())
	maps.Copy(methods, c.uiDriveMethods()) // 只在 CV_UI_DRIVE=1 时有
	if c.server, err = ipc.StartWithMethods(ctx, c.DB.Layout.Root, func(ctx context.Context) (any, error) {
		return c.DB.ListJobs(ctx)
	}, methods); err != nil {
		return err
	}
	return nil
}

// Close 先停队列和本机通道，再关数据库。
func (c *core) Close() {
	if c.offLog != nil {
		defer c.offLog()
	}
	if c.unsubscribe != nil {
		c.unsubscribe()
	}
	if c.offLibrary != nil {
		c.offLibrary()
	}
	c.cancel()
	if c.server != nil {
		c.server.Close()
	}
	c.workers.Wait()
	if c.offGitHub != nil {
		c.offGitHub()
	}
	if c.closeDemoSite != nil {
		c.closeDemoSite()
	}
	if c.Interview != nil {
		c.Interview.Close() // 等模拟面试的补搜、评证记完账
	}
	if c.Ability != nil {
		c.Ability.Close()
	}
	if c.Models != nil {
		c.Models.Close()
	}
	if c.DB != nil {
		if err := c.DB.Close(); err != nil {
			logf("关数据库：%v", err)
		}
	}
}

// setPDFReader 接上读 PDF 的隐藏页面（导入旧简历用）。
func (c *core) setPDFReader(pages browser.HiddenPages) {
	read := resume.ReadPDF(func(ctx context.Context, pdf []byte) (resume.PDFReadback, error) {
		raw, err := pages.Eval(ctx, "index.html", "return window.readResumePDF("+strconv.Quote(base64.StdEncoding.EncodeToString(pdf))+")")
		if err != nil {
			return resume.PDFReadback{}, err
		}
		var readback resume.PDFReadback
		err = json.Unmarshal(raw, &readback)
		return readback, err
	})
	c.pdfReader.Store(&read)
}

func (c *core) readPDF(ctx context.Context, pdf []byte) (resume.PDFReadback, error) {
	read := c.pdfReader.Load()
	if read == nil {
		return resume.PDFReadback{}, errors.New("PDF 读取尚未就绪，请稍后再试")
	}
	return (*read)(ctx, pdf)
}

// direction 是助手提示词里的当前求职方向：「后端开发 · 校招」。没建方向时为空。
func (c *core) direction(ctx context.Context) (string, error) {
	id, err := c.Profile.CurrentTarget(ctx)
	if err != nil || id == 0 {
		return "", err
	}
	targets, err := c.Profile.Targets(ctx)
	if err != nil {
		return "", err
	}
	for _, t := range targets {
		if t.ID == id {
			return t.Name + " · " + jobTypeName[t.JobType], nil
		}
	}
	return "", nil
}

var jobTypeName = map[profile.JobType]string{profile.Campus: "校招", profile.Intern: "实习", profile.Social: "社招"}
