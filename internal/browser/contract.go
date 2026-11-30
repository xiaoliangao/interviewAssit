package browser

// 第 6 步「浏览器层」的接口约定（主持人维护，11-30）。P（页面工具）、O（对外动作与调度）、
// H（浏览器宿主）三位 worker 都不改这个文件；要改签名在回执里提。

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"golang.org/x/net/publicsuffix"
)

// SessionKind 是三个持久会话之一（BRW-01）。会话是磁盘上的一份登录数据，不是进程；
// 网申助手去新公司的网站也用 SessionJobs，不新建会话。
type SessionKind string

const (
	SessionBoss   SessionKind = "boss"   // BOSS 直聘
	SessionJobs   SessionKind = "jobs"   // 官网与网申：各家官网、网申系统、牛客共用
	SessionNormal SessionKind = "normal" // 普通浏览
)

// FrameRef 指页面里的一个文档：空串是顶层文档，子框架（含跨源 iframe）用 Page.Frames 返回的编号。
type FrameRef string

type Frame struct {
	Ref    FrameRef `json:"ref"`
	Origin string   `json:"origin"`
	URL    string   `json:"url"`
}

// Page 是一个站点页面的包装（H 实现）。页面工具（P）、以后的 BOSS 包和网申助手只认它，不直接碰 MyGo。
// 一个 Page 同一时间只给一个 goroutine 用。页面关掉后所有方法返回 ErrPageClosed。
type Page interface {
	Session() SessionKind
	// Platform 是限频、让出和暂停用的键，见 PlatformOf。
	Platform() string
	URL() string
	// Navigate 加载地址并等加载完成。只允许 https；测试模式另放行 127.0.0.1 和 localhost 的 http。
	Navigate(ctx context.Context, rawURL string) error
	// WaitIdle 等当前文档加载完、且 DOM 连续 quiet 没有变化（页面自己跳转、异步渲染之后用）；最多等到 ctx 结束。
	WaitIdle(ctx context.Context, quiet time.Duration) error
	// Frames 列出顶层文档和已登记的子框架。
	Frames(ctx context.Context) ([]Frame, error)
	// Eval 在隔离环境（macOS 的具名 WKContentWorld）里运行 App 自带的脚本：script 是函数体，可以 await，
	// 用 return 返回；input 编码成 JSON，脚本里叫 input。返回 return 的值的 JSON。
	// script 只能是 pagescripts 里 embed 的固定文本，页面内容和你的值一律走 input，不拼进脚本。
	// 页面自己的脚本看不到我们的变量；脚本只读 DOM、写值、点页面上已有的元素，不发网络请求（BRW-03）。
	Eval(ctx context.Context, frame FrameRef, script string, input any) (json.RawMessage, error)
}

// Gate 在每个页面动作（读快照除外）之前调用：等你在这个站点操作后的让出期过去、等这个平台的限频令牌。
// 平台被暂停或全部后台任务被暂停时返回 ErrPaused，离线时返回 ErrOffline。O 在 internal/tasks 里实现。
type Gate interface {
	Wait(ctx context.Context, platform string) error
}

// Yielder：你在某个站点窗口里点击或打字时，H 调 Yield(platform, YieldFor)，后台在这个平台让出（BRW-06）。
type Yielder interface {
	Yield(platform string, d time.Duration)
}

// YieldFor 是你在前台操作后，后台让出的时长（BRW-06）。
const YieldFor = 60 * time.Second

// BlockedError：页面上出现图形验证码、滑块、短信验证，或平台的额度提示（「还剩 N 次」、当日上限）。
// 不做任何绕过；队列收到它就暂停这个平台并出「待处理」卡片（OUT-10）。P 检测并返回，O 处理。
type BlockedError struct {
	Platform string `json:"platform"`
	Kind     string `json:"kind"`   // captcha、slider、sms、quota
	Detail   string `json:"detail"` // 页面上的提示原文片段，如「今日还剩 3 次」；不含你的值
}

func (e *BlockedError) Error() string {
	return fmt.Sprintf("%s 出现%s，已停下", e.Platform, blockedLabels[e.Kind])
}

var blockedLabels = map[string]string{"captcha": "图形验证码", "slider": "滑块验证", "sms": "短信验证", "quota": "平台次数提示"}

// BlockedLabel 是验证类型的中文名，给卡片标题用。
func BlockedLabel(kind string) string {
	if label, ok := blockedLabels[kind]; ok {
		return label
	}
	return "平台验证"
}

// StructureError：页面结构和预期不符（BRW-16）。Outline 是不含任何文字的结构大纲（标签、角色、层级、个数），
// 可以放进卡片和日志。O 收到它：这个平台暂停、任务转「等你处理」。
type StructureError struct {
	Platform string `json:"platform"`
	Expected string `json:"expected"` // 缺了哪一项，如「岗位列表」
	Outline  string `json:"outline"`
}

func (e *StructureError) Error() string { return "页面结构不符：缺少" + e.Expected }

var (
	ErrPageClosed = errors.New("页面已关闭")
	ErrPaused     = errors.New("这个平台的后台任务已暂停")
	ErrOffline    = errors.New("网络不可用")
	// ErrSubmitBlocked：要点的是提交类按钮（会把申请、消息发出去的），由工具层拦下（BRW-05）。拦截不靠模型判断。
	ErrSubmitBlocked = errors.New("提交类按钮由工具层拦下，停在提交前")
	// ErrNotClicked：脚本明确报告没找到按钮、没有点。对外动作记失败、可以重发（OUT-03）。其他错误一律按「结果不明」。
	ErrNotClicked = errors.New("没找到按钮，没有点")
	// ErrScriptResult：页面脚本的返回值不符合 JSON schema（BRW-04），按失败处理。
	ErrScriptResult = errors.New("页面脚本的返回值不合格")
	// ErrLeaveSite：要离开当前公司的域名，需要你同意（第 9 步的网申助手用；第 6 步只需返回这个错误）。
	ErrLeaveSite = errors.New("要离开当前网站，需要你同意")
)

// 认得出的网申系统：同一系统的公司共用限频和站点经验。
var atsHosts = map[string]string{
	"mokahr.com": "moka",
	"beisen.com": "beisen", "italent.cn": "beisen",
	"feishu.cn": "feishu", "larksuite.com": "feishu",
}

// PlatformOf 把地址换成平台键：BOSS 是 "boss"；认得出的网申系统用系统名；其余用可注册域名（如 meituan.com）；
// 本机测试地址用 "local"；解析不了返回空串。
func PlatformOf(rawURL string) string {
	u, err := url.Parse(rawURL)
	if err != nil || u.Hostname() == "" {
		return ""
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if host == "localhost" || host == "127.0.0.1" || host == "::1" {
		return "local"
	}
	domain, err := publicsuffix.EffectiveTLDPlusOne(host)
	if err != nil {
		return host
	}
	if domain == "zhipin.com" {
		return "boss"
	}
	if name, ok := atsHosts[domain]; ok {
		return name
	}
	return domain
}
