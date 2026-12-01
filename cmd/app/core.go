package main

// 第 2 步数据层接进 App：密钥文件、数据库、任务队列、命令行用的本机通道；数据一变就通知界面刷新（DATA-09）。

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"maps"
	"strconv"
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
	"cv/internal/followup"
	"cv/internal/github"
	"cv/internal/inbound"
	"cv/internal/intake"
	"cv/internal/interview"
	"cv/internal/ipc"
	"cv/internal/jev"
	"cv/internal/jobs"
	"cv/internal/library"
	"cv/internal/llm"
	"cv/internal/llm/redact"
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
	// 第 10、11 步：收信（E）、进度识别（P，接上前收进来的消息留着下次补）、面经与题库（K）
	Inbound  *inbound.Service
	Signals  followup.Signals
	Library  *library.Service
	Progress *progress.Service
	Offers   followup.Offers // 给 P 的 Offer 抽取口（offersRef 经它转给 OfferService）
	Prep     followup.Prep   // 给 P 的备面口（同上，指向 Interview）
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
	// decided 由助手接上：对话出的卡片处理完，把结果作为事件写回那段对话
	decided proposals.DecidedFunc

	cancel      context.CancelFunc
	cardsDone   chan struct{}
	queueDone   chan struct{}
	server      *ipc.Server
	unsubscribe func()
}

func openCore(dataDir string) (_ *core, err error) {
	ctx, cancel := context.WithCancel(context.Background())
	c := &core{cancel: cancel, queueDone: make(chan struct{}), cardsDone: make(chan struct{})}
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
	if c.DB, err = store.Open(ctx, dataDir); err != nil {
		return nil, err
	}

	// 日志打码：登记库里的姓名、拼音也遮上；登记库读不出来时退回只认常见格式的打码。
	registry := c.DB.Registry(c.Sealer)
	mask, err := redact.NewLogMasker(ctx, registry, redact.Options{})
	if err != nil {
		mask = redact.MaskForLog
	}
	if c.Log, err = applog.New(c.DB.Layout.Logs, mask, time.Now); err != nil {
		return nil, err
	}

	queue := tasks.New(c.DB, tasks.Options{Now: time.Now})
	if err = queue.RegisterBackup(ctx); err != nil {
		return nil, err
	}
	c.Queue = queue // 有了它 Close 才等队列停下
	c.Cards = proposals.New(proposals.Deps{
		DB:    c.DB,
		Queue: queue,
		Decided: func(ctx context.Context, d proposals.Decision) error {
			if c.decided == nil {
				return nil
			}
			return c.decided(ctx, d)
		},
	})
	// 记忆库：注册删除后的清理、每天的有效期检查，和记忆冲突卡片（同意时只能选一项）
	c.Memory = memory.New(memory.Deps{DB: c.DB, Queue: queue, Proposals: c.Cards, Now: time.Now, Log: c.Log.Log})
	if err = c.Memory.RegisterTasks(ctx); err != nil {
		return nil, err
	}
	for kind, handler := range c.Memory.CardHandlers() {
		if err = c.Cards.Register(kind, handler); err != nil {
			return nil, err
		}
	}
	// 对外动作记账（第 6 步）：结果不明、平台验证、页面结构不符三种卡片；启动和每轮队列都会恢复没结果的动作
	c.Outward = outward.New(outward.Deps{DB: c.DB, Queue: queue, Proposals: c.Cards, Log: c.Log.Log})
	for kind, handler := range c.Outward.CardHandlers() {
		if err = c.Cards.Register(kind, handler); err != nil {
			return nil, err
		}
	}
	// 资料库（第 7 步 R）：经历、目标、登记、附件；助手提的改求职目标卡片（change.target）
	c.Profile = profile.New(profile.Deps{DB: c.DB, Registry: c.DB.Registry(c.Sealer), Now: time.Now})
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
		DB: c.DB, Registry: c.DB.Registry(c.Sealer), Queue: queue, Caller: c.Models, ReadPDF: c.readPDF,
		SaveAttachment: func(ctx context.Context, path, kind, title string) (int64, error) {
			a, err := c.Profile.ImportAttachment(ctx, path, kind, title)
			return a.ID, err
		},
		Now: time.Now, Log: c.Log.Log,
	})
	// 第 8 步。顺序：打分 → 岗位库（过期检查交给采集，采集稍后建，用 checkLater 转一手）→ 采集 → 联网。
	// 都要在队列开跑前注册好任务；采集开后台页面时浏览器宿主已经建好（main 在 MyGo 起来后接上 c.Browser）。
	c.Rank = rank.New(rank.Deps{
		DB: c.DB, Queue: queue, Caller: c.Models, Profile: c.Profile, Memory: c.Memory,
		Evals: c.DB.Layout.Evals, Now: time.Now, Log: c.Log,
	})
	c.Jobs = jobs.New(jobs.Deps{DB: c.DB, Queue: queue, Proposals: c.Cards, Checker: checkLater{c}, Now: time.Now, Log: c.Log})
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
		DB: c.DB, Store: c.Jobs, Targets: c.Profile, Queue: queue, Caller: c.Models,
		Sessions: browser.NewSessions(), Open: c.openHidden, TestMode: checkMode(),
		BOSSSearchURL: demoBOSSSearchURL(),
	})
	if c.Web, err = web.New(web.Deps{
		DB: c.DB, Layout: c.DB.Layout, Secrets: c.Secrets, Caller: c.Models, Redactor: c.Models,
		Articles: c.Collect, Postings: c.Collect, Store: c.Jobs, Scorer: c.Rank,
		CurrentTarget: c.Profile.CurrentTarget, Now: time.Now, Log: c.Log.Log, Options: webOptions(),
	}); err != nil {
		return nil, err
	}
	c.Web.Register(queue)
	if err = c.openApply(ctx, queue); err != nil {
		return nil, err
	}
	startFollowup, err := c.openFollowup(ctx, queue)
	if err != nil {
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
		DB: c.DB, Queue: queue, Caller: c.Models,
		Compactor:            compact.New(c.Models, compact.Options{}),
		Proposals:            c.Cards,
		Publish:              publishAgent,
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
		ContextWindow:        func(context.Context) (int, error) { return 0, nil }, // 未知就按软上限压缩
		Direction:            c.direction,
	}); err != nil {
		return nil, err
	}
	c.decided = c.Assistant.ProposalDecided

	go func() {
		defer close(c.cardsDone)
		if err := c.Cards.Run(ctx); err != nil && !errors.Is(err, context.Canceled) {
			logf("卡片过期扫描停了：%v", err)
		}
	}()

	go func() {
		defer close(c.queueDone)
		if err := c.Queue.Run(ctx); err != nil && !errors.Is(err, context.Canceled) {
			logf("任务队列停了：%v", err)
		}
	}()
	startFollowup()

	methods := c.Assistant.IPCMethods()
	maps.Copy(methods, uiDriveMethods()) // 只在 CV_UI_DRIVE=1 时有
	if c.server, err = ipc.StartWithMethods(ctx, c.DB.Layout.Root, func(ctx context.Context) (any, error) {
		return c.DB.ListJobs(ctx)
	}, methods); err != nil {
		return nil, err
	}

	// 发给所有 App 自己的页面（主窗口、浏览器窗口左右两栏），站点页面收不到
	c.unsubscribe = c.DB.Subscribe(func(change store.Change) { _ = dataChanged.Broadcast(change) })
	return c, nil
}

// Close 先停队列和本机通道，再关数据库。
func (c *core) Close() {
	if c.unsubscribe != nil {
		c.unsubscribe()
	}
	if c.offLibrary != nil {
		c.offLibrary()
	}
	if c.offGitHub != nil {
		c.offGitHub()
	}
	c.cancel()
	if c.server != nil {
		c.server.Close()
	}
	if c.Queue != nil {
		for _, done := range []chan struct{}{c.queueDone, c.cardsDone} {
			select {
			case <-done:
			case <-time.After(5 * time.Second):
				logf("后台服务 5 秒内没停下")
			}
		}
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
