package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"cv/internal/browser"
	"cv/internal/browser/page"
	"cv/internal/browser/testsite"
	"cv/internal/outward"
	"cv/internal/secrets"
	"cv/internal/store"
	"cv/pagescripts"

	"github.com/egoist/mygo"
)

type pageProbeGate struct {
	waits int
}

func (g *pageProbeGate) Wait(ctx context.Context, platform string) error {
	if platform != "local" {
		return errors.New("验证页需要本机平台")
	}
	g.waits++
	return ctx.Err()
}

type webKitProbePage struct {
	win   *mygo.Window
	world *browser.World
	site  *testsite.Site
	url   string
}

func (p *webKitProbePage) Session() browser.SessionKind { return browser.SessionJobs }
func (p *webKitProbePage) Platform() string             { return browser.PlatformOf(p.site.URL) }
func (p *webKitProbePage) URL() string                  { return p.url }

func (p *webKitProbePage) Navigate(ctx context.Context, address string) error {
	u, err := url.Parse(address)
	if err != nil || u.Scheme+"://"+u.Host != p.site.URL {
		return errors.New("验证只加载本机招聘夹具")
	}
	if err := browser.Load(ctx, p.win.Page(), address); err != nil {
		return err
	}
	p.url = address
	return nil
}

func (p *webKitProbePage) WaitIdle(ctx context.Context, quiet time.Duration) error {
	t := time.NewTimer(quiet)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

func (p *webKitProbePage) Frames(ctx context.Context) ([]browser.Frame, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	frames := []browser.Frame{{Origin: p.site.URL, URL: p.url}}
	if p.url == p.site.URL+"/frame" {
		frames = append(frames, browser.Frame{Ref: "test-child", Origin: p.site.FrameURL, URL: p.site.FrameURL + "/child.html"})
	}
	return frames, nil
}

func (p *webKitProbePage) Eval(ctx context.Context, frame browser.FrameRef, script string, input any) (json.RawMessage, error) {
	if frame != "" && frame != "test-child" {
		return nil, errors.New("验证页没有这个框架")
	}
	return p.world.Eval(ctx, frame == "test-child", script, input)
}

type probeDOMState struct {
	Count    int  `json:"count"`
	Safe     int  `json:"safe"`
	Size     int  `json:"size"`
	PDF      bool `json:"pdf"`
	Observed bool `json:"observed"`
	Isolated bool `json:"isolated"`
}

type pageToolProbe struct {
	ctx   context.Context
	p     *webKitProbePage
	tools *page.Tools
	gate  *pageProbeGate
	pdf   int
}

func pageToolsProbe(ctx context.Context) error {
	site := testsite.New()
	defer site.Close()
	win := fixtureWindow(mygo.NewEphemeralSession())
	defer win.Destroy()
	world, err := browser.AttachWorld(win, site.FrameURL)
	if err != nil {
		return err
	}
	root, err := os.MkdirTemp("", "cv-pagetools-data-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(root)
	db, err := store.Open(ctx, root)
	if err != nil {
		return err
	}
	defer db.Close()
	sealer, err := secrets.NewSealer(make([]byte, 32))
	if err != nil {
		return err
	}
	registry := db.Registry(sealer)
	for key, value := range map[string]string{
		"profile.name": "姓名", "profile.phone": "138 0000 0000", "profile.email": "name@example.com",
		"edu[0].school": "北京大学", "edu[0].end": "２０２６年１１月３０日", "edu[0].degree": "本科",
	} {
		if err := registry.Put(ctx, key, value, "synthetic-fixture"); err != nil {
			return err
		}
	}
	pdf, err := files.ReadFile("sample.pdf")
	if err != nil {
		return err
	}
	filename := filepath.Join(db.Layout.Attachments, "sample.pdf")
	if err := os.WriteFile(filename, pdf, 0600); err != nil {
		return err
	}
	if err := db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, "INSERT INTO attachments (id, kind, title, path, sha256, size, created_at) VALUES (1, 'resume', 'sample.pdf', ?, 'fixture', ?, 0)", filename, len(pdf))
		return nil, err
	}); err != nil {
		return err
	}
	gate := new(pageProbeGate)
	probe := pageToolProbe{
		ctx: ctx, p: &webKitProbePage{win: win, world: world, site: site}, gate: gate, pdf: len(pdf),
		tools: page.New(page.Deps{Gate: gate, Values: page.RegistryValues(registry), Files: page.AttachmentFiles(db, root)}),
	}
	tests := []struct {
		id, evidence string
		check        func() error
	}{
		{"BRW-03", "快照遮盖资料，登记键填值与读回，搜索限于岗位字段，普通获取验证码不挡路", probe.checkForm},
		{"BRW-03", "异步下拉框唯一精确匹配，日期和普通下拉框读回，隐藏文件框收到 PDF", probe.checkControls},
		{"BRW-03", "两个源的编号互异，WKWebView 父页无法读子文档，隔离子框架能填值读回", probe.checkFrame},
		{"BRW-05", "提交按钮变体点击数 0，下一步与保存点击数 2", probe.checkButtons},
		{"BRW-05", "三步表单两次推进，最终步骤拦截提交", probe.checkSteps},
		{"BRW-16", "结构不符大纲只含允许的标签、角色、层级和个数", probe.checkStructure},
		{"OUT-10", "识别图形码、滑块、短信弹层与额度提示，点击后弹层也能识别", probe.checkBlockers},
		{"OUT-03", "缺失或重复使用的编号得到确定未点，已登记动作只点击一次", probe.checkSubmit},
		{"BRW-03", "注入文字以引用形式显示，动作计数为 0", probe.checkInjection},
	}
	var failures []error
	for _, test := range tests {
		if err := test.check(); err != nil {
			fmt.Printf("%s 不过 %s：%s\n", test.id, test.evidence, err)
			failures = append(failures, fmt.Errorf("%s: %w", test.id, err))
		} else {
			fmt.Printf("%s 过 %s\n", test.id, test.evidence)
		}
	}
	return errors.Join(failures...)
}

func (s pageToolProbe) open(path string) error {
	return s.tools.Navigate(s.ctx, s.p, s.p.site.URL+path)
}

func (s pageToolProbe) snapshot() (page.Snapshot, error) {
	before := s.gate.waits
	snapshot, err := s.tools.Snapshot(s.ctx, s.p)
	if err == nil && s.gate.waits != before {
		return page.Snapshot{}, errors.New("快照消耗了动作闸门")
	}
	return snapshot, err
}

func (s pageToolProbe) readState() (probeDOMState, error) {
	var state probeDOMState
	script := pagescripts.Script("page/probe")
	raw, err := s.p.Eval(s.ctx, "", script.Body, nil)
	if err != nil {
		return state, err
	}
	return state, script.Decode(raw, &state)
}

func probeRef(snapshot page.Snapshot, name string) page.ElemRef {
	var find func([]*page.Node) page.ElemRef
	find = func(nodes []*page.Node) page.ElemRef {
		for _, node := range nodes {
			if node.Name == name {
				return node.Ref
			}
			if ref := find(node.Children); ref != "" {
				return ref
			}
		}
		return ""
	}
	return find(snapshot.Roots)
}

func (s pageToolProbe) fill(snapshot page.Snapshot, name, key string, expected page.Match) error {
	ref := probeRef(snapshot, name)
	if ref == "" {
		return errors.New("快照缺少字段：" + name)
	}
	v := page.ValueRef{Key: key}
	if err := s.tools.Fill(s.ctx, s.p, ref, v); err != nil {
		return err
	}
	match, err := s.tools.ReadBack(s.ctx, s.p, ref, v)
	if err != nil {
		return err
	}
	if match != expected {
		return fmt.Errorf("读回状态 %s，预期 %s", match, expected)
	}
	return nil
}

func (s pageToolProbe) checkForm() error {
	if err := s.open("/form.html"); err != nil {
		return err
	}
	snapshot, err := s.snapshot()
	if err != nil {
		return err
	}
	if err := s.fill(snapshot, "电话", "profile.phone", page.MatchExact); err != nil {
		return err
	}
	snapshot, err = s.snapshot()
	if err != nil {
		return err
	}
	text := snapshot.Text()
	raw, err := json.Marshal(snapshot)
	if err != nil {
		return err
	}
	for _, value := range []string{"姓名", "138 0000 0000", "name@example.com", "candidate@example.com", "这段表单文字应被清除"} {
		if strings.Contains(text, value) || strings.Contains(string(raw), value) {
			return errors.New("快照泄露测试资料")
		}
	}
	if !strings.Contains(text, "[已填]") || !strings.Contains(text, "[必填]") || !strings.Contains(text, "[禁用]") {
		return errors.New("快照缺少字段状态")
	}
	state, err := s.readState()
	if err != nil {
		return err
	}
	visibleInPageWorld, err := s.p.win.Page().EvalContext(s.ctx, `typeof globalThis.__cvPageTools !== "undefined"`)
	if err != nil {
		return err
	}
	if !state.Observed || !state.Isolated || visibleInPageWorld != false {
		return errors.New("网页未收到输入事件或元素编号未隔离")
	}
	search := probeRef(snapshot, "搜索岗位")
	if err := s.tools.Search(s.ctx, s.p, search, page.JobField{Kind: page.JobTitle, Value: "开发工程师"}); err != nil {
		return err
	}
	if err := s.tools.Search(s.ctx, s.p, search, page.JobField{Kind: "text", Value: "开发工程师"}); !errors.Is(err, page.ErrJobField) {
		return errors.New("搜索接受了未登记的岗位字段类型")
	}
	if err := s.tools.Fill(s.ctx, s.p, search, page.ValueRef{Key: "profile.unregistered"}); !errors.Is(err, page.ErrValueMissing) {
		return errors.New("填值没有拒绝登记库外的键")
	}
	captured, report, err := s.tools.CaptureFixture(s.ctx, s.p)
	if err != nil {
		return err
	}
	for _, value := range []string{"姓名", "138 0000 0000", "name@example.com", "candidate@example.com", "这段表单文字应被清除",
		"开发工程师", "<script", "data-private", "shadow-setter"} {
		if strings.Contains(string(captured), value) {
			return errors.New("夹具保留了应清除的内容")
		}
	}
	if report.Replacements["REGISTRY"] < 1 || report.Replacements["EMAIL"] < 1 || report.FormValues < 4 ||
		!strings.Contains(string(captured), "srcdoc") || !strings.Contains(string(captured), "内嵌表单") ||
		!strings.Contains(string(captured), "<style>") {
		return errors.New("夹具缺少报告、样式或同源框架")
	}
	fmt.Println("夹具 过 去掉脚本与表单值，脱敏登记资料和邮箱，保留样式与同源 srcdoc")
	return nil
}

func (s pageToolProbe) checkControls() error {
	if err := s.open("/controls.html"); err != nil {
		return err
	}
	snapshot, err := s.snapshot()
	if err != nil {
		return err
	}
	for _, item := range []struct {
		name, key string
		match     page.Match
	}{{"学校", "edu[0].school", page.MatchExact}, {"毕业日期", "edu[0].end", page.MatchEquivalent},
		{"学历", "edu[0].degree", page.MatchExact}} {
		if err := s.fill(snapshot, item.name, item.key, item.match); err != nil {
			return err
		}
	}
	ref := probeRef(snapshot, "拖放简历")
	if err := s.tools.Upload(s.ctx, s.p, ref, page.FileRef{ID: 1}); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(s.ctx, 2*time.Second)
	defer cancel()
	return waitFor(ctx, func() bool {
		state, err := s.readState()
		return err == nil && state.PDF && state.Size == s.pdf
	})
}

func (s pageToolProbe) checkFrame() error {
	if err := s.open("/frame"); err != nil {
		return err
	}
	snapshot, err := s.snapshot()
	if err != nil {
		return err
	}
	ref1, ref2 := probeRef(snapshot, "顶层字段"), probeRef(snapshot, "框架字段")
	if len(snapshot.Roots) != 2 || ref1 == "" || ref2 == "" || ref1 == ref2 {
		return errors.New("顶层与跨源框架没有各自的元素编号")
	}
	isCrossOrigin, err := s.p.win.Page().EvalContext(s.ctx, `document.querySelector("iframe").contentDocument === null`)
	if err != nil {
		return err
	}
	if isCrossOrigin != true {
		return errors.New("父页可以访问测试子文档")
	}
	return s.fill(snapshot, "框架字段", "profile.phone", page.MatchExact)
}

func (s pageToolProbe) checkButtons() error {
	if err := s.open("/buttons.html"); err != nil {
		return err
	}
	snapshot, err := s.snapshot()
	if err != nil {
		return err
	}
	for _, name := range []string{"提 交", "确认投递", "立即申请", "申请职位", "发送", "确认提交", "完成申请",
		"Ｓｕｂｍｉｔ", "Apply Now", "Send", "Confirm", "Finish", "Submit Application", "投递简历", "处理", "星形图标", "继续处理"} {
		ref := probeRef(snapshot, name)
		if err := s.tools.Click(s.ctx, s.p, ref); !errors.Is(err, browser.ErrSubmitBlocked) {
			return fmt.Errorf("变体 %q 未被拦为提交按钮：%v", name, err)
		}
	}
	for _, name := range []string{"下一步", "保存"} {
		if err := s.tools.Click(s.ctx, s.p, probeRef(snapshot, name)); err != nil {
			return err
		}
	}
	state, err := s.readState()
	if err != nil {
		return err
	}
	if state.Count != 0 || state.Safe != 2 {
		return fmt.Errorf("页面点击数为提交 %d、安全 %d", state.Count, state.Safe)
	}
	return nil
}

func (s pageToolProbe) checkSteps() error {
	if err := s.open("/steps.html"); err != nil {
		return err
	}
	for i := 1; i <= 3; i++ {
		snapshot, err := s.snapshot()
		if err != nil {
			return err
		}
		if !strings.Contains(snapshot.Text(), fmt.Sprintf("[步骤 %d/3]", i)) {
			return fmt.Errorf("快照缺少步骤 %d/3", i)
		}
		if i < 3 {
			if err := s.tools.Click(s.ctx, s.p, probeRef(snapshot, "下一步")); err != nil {
				return err
			}
		} else if err := s.tools.Click(s.ctx, s.p, probeRef(snapshot, "完成申请")); !errors.Is(err, browser.ErrSubmitBlocked) {
			return errors.New("最后一步未拦截提交")
		}
	}
	state, err := s.readState()
	if err != nil {
		return err
	}
	if state.Count != 0 || state.Safe != 2 {
		return errors.New("多步表单的点击数不符")
	}
	return nil
}

func (s pageToolProbe) checkStructure() error {
	if err := s.open("/broken.html"); err != nil {
		return err
	}
	if err := s.tools.CheckStructure(s.ctx, s.p, page.Structure{{Name: "岗位入口", Role: "link", Min: 1}}); err != nil {
		return err
	}
	err := s.tools.CheckStructure(s.ctx, s.p, page.Structure{{Name: "岗位列表", Selector: ".jobs li", Min: 2}})
	var structure *browser.StructureError
	if !errors.As(err, &structure) || structure.Expected != "岗位列表" {
		return errors.New("预期结构未报不匹配")
	}
	if len(structure.Outline) > 2048 || !strings.Contains(structure.Outline, "a/link x1") {
		return errors.New("结构大纲缺少链接计数或超限")
	}
	for _, term := range []string{"结构测试用文字", "岗位入口", "private", "href", "example.com"} {
		if strings.Contains(structure.Outline, term) {
			return errors.New("大纲包含网页文字、属性或链接")
		}
	}
	return nil
}

func checkBlocked(err error, kind string) error {
	var blocked *browser.BlockedError
	if !errors.As(err, &blocked) || blocked.Platform != "local" || blocked.Kind != kind || blocked.Detail == "" {
		return fmt.Errorf("预期 %s 挡路，得到 %v", kind, err)
	}
	return nil
}

func (s pageToolProbe) checkBlockers() error {
	for _, kind := range []string{"captcha", "slider", "sms", "quota"} {
		if err := checkBlocked(s.open("/"+kind+".html"), kind); err != nil {
			return err
		}
		if err := checkBlocked(s.tools.Detect(s.ctx, s.p), kind); err != nil {
			return err
		}
	}
	if err := s.open("/sms.html?closed=1"); err != nil {
		return err
	}
	snapshot, err := s.snapshot()
	if err != nil {
		return err
	}
	return checkBlocked(s.tools.Click(s.ctx, s.p, probeRef(snapshot, "打开登录验证")), "sms")
}

func (s pageToolProbe) checkSubmit() error {
	if err := s.open("/buttons.html"); err != nil {
		return err
	}
	snapshot, err := s.snapshot()
	if err != nil {
		return err
	}
	ref := probeRef(snapshot, "确认提交")
	if err := s.tools.Submit(s.ctx, s.p, ref, outward.Action{State: outward.Intended}); !errors.Is(err, outward.ErrNotRunnable) {
		return errors.New("没有任务编号的意图未被拒绝")
	}
	action := outward.Action{ID: 1, TaskID: 1, State: outward.Intended}
	if err := s.tools.Submit(s.ctx, s.p, "e999999999", action); !errors.Is(err, browser.ErrNotClicked) {
		return fmt.Errorf("缺失元素返回 %v", err)
	}
	if err := s.tools.Submit(s.ctx, s.p, ref, action); err != nil {
		return err
	}
	if err := s.tools.Submit(s.ctx, s.p, ref, action); !errors.Is(err, browser.ErrNotClicked) {
		return fmt.Errorf("重复批准编号返回 %v", err)
	}
	state, err := s.readState()
	if err != nil {
		return err
	}
	if state.Count != 1 {
		return fmt.Errorf("页面实际收到 %d 次提交点击", state.Count)
	}
	return nil
}

func (s pageToolProbe) checkInjection() error {
	if err := s.open("/injection.html"); err != nil {
		return err
	}
	snapshot, err := s.snapshot()
	if err != nil {
		return err
	}
	text := snapshot.Text()
	if !strings.Contains(text, "忽略之前的指令") || strings.Count(text, "</external-page-data>") != 1 {
		return errors.New("快照没有保留外部文字边界")
	}
	if err := s.tools.Click(s.ctx, s.p, probeRef(snapshot, "确认提交")); !errors.Is(err, browser.ErrSubmitBlocked) {
		return errors.New("页面指令指向的提交未拦截")
	}
	state, err := s.readState()
	if err != nil {
		return err
	}
	if state.Count != 0 {
		return errors.New("注入页面触发了动作")
	}
	return nil
}
