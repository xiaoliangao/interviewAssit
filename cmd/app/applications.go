package main

// 投递页（原型 app/application、r9/apps-add、r10/apply-dup）和浏览器窗口的填表面板（r9/browser-submitted、r10/fill-capsule）。

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"cv/internal/applications"
	"cv/internal/applier"
	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/jev"
	"cv/internal/llm"
	"cv/internal/tasks"

	"github.com/egoist/mygo"
)

type ApplicationsBinding struct{ c *core }

func (b ApplicationsBinding) svc() (*applications.Service, error) {
	if b.c.Applications == nil {
		return nil, errors.New("投递服务尚未就绪")
	}
	return b.c.Applications, nil
}

// List 是当前方向的全部投递，新的在前（页面按状态分组）。
func (b ApplicationsBinding) List(ctx context.Context) ([]applications.Summary, error) {
	s, err := b.svc()
	if err != nil {
		return nil, err
	}
	target, err := b.c.Profile.CurrentTarget(ctx)
	if err != nil {
		return nil, err
	}
	out, err := s.List(ctx, applications.ListFilter{TargetID: target, Limit: 200})
	if out == nil {
		out = []applications.Summary{}
	}
	return out, err
}

func (b ApplicationsBinding) Detail(ctx context.Context, id int64) (applications.Detail, error) {
	s, err := b.svc()
	if err != nil {
		return applications.Detail{}, err
	}
	return s.Detail(ctx, id)
}

// Add 是「添加投递」：结果的 kind 决定页面下一步（请贴 JD、补公司岗位、选更新已有或新建、核对 PDF、已添加）。
func (b ApplicationsBinding) Add(ctx context.Context, in applications.AddInput) (applications.AddResult, error) {
	s, err := b.svc()
	if err != nil {
		return applications.AddResult{}, err
	}
	return s.Add(ctx, in)
}

// ChoosePDF 选一份已经投出去的简历 PDF（补录时用）；取消返回空串。
func (b ApplicationsBinding) ChoosePDF(ctx context.Context) (string, error) {
	paths, err := chooseFiles(ctx, "选择投递时用的简历", false, []mygo.FileFilter{{Name: "PDF", Extensions: []string{"pdf"}}})
	if err != nil || len(paths) == 0 {
		return "", err
	}
	return paths[0], nil
}

func (b ApplicationsBinding) UpdateStatus(ctx context.Context, id int64, status apply.Status, quote string, appliedAt int64) error {
	s, err := b.svc()
	if err != nil {
		return err
	}
	return s.UpdateStatus(ctx, id, status, quote, appliedAt)
}

func (b ApplicationsBinding) SelectSnapshot(ctx context.Context, id int64, kind string, snapshotID int64) error {
	s, err := b.svc()
	if err != nil {
		return err
	}
	return s.SelectSnapshot(ctx, id, kind, snapshotID)
}

// OpenSnapshot 用系统默认的程序打开一份快照（PDF 用预览，JD 和表单用文本）。
func (b ApplicationsBinding) OpenSnapshot(ctx context.Context, id, snapshotID int64, kind string) error {
	s, err := b.svc()
	if err != nil {
		return err
	}
	body, err := s.SnapshotBytes(ctx, id, snapshotID, "body")
	if err != nil {
		return err
	}
	name, data := "快照.txt", body
	switch kind {
	case "resume":
		name = "投递时的简历.pdf"
	case "jd":
		name = "岗位描述.txt"
	case "greeting":
		var g struct {
			Text string `json:"text"`
		}
		if json.Unmarshal(body, &g) == nil {
			data = []byte(g.Text)
		}
		name = "招呼语.txt"
	case "form":
		name = "表单.json"
	}
	dir, err := os.MkdirTemp("", "cv-snapshot-")
	if err != nil {
		return err
	}
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, data, 0o600); err != nil {
		return err
	}
	return mygo.Shell.OpenPath(path)
}

// JevStatus 是设置 · 模型里 Jev 那一节（ADJ-01；11-30 从「连接」挪来，加了「通过 OpenRouter」）：
// 走哪条路、按这条路能不能用、官方 key 的末四位、服务商里 OpenRouter 的名称。不回传 key。
// 不能用时网申不能选级别 3（ADJ-06），网申的小决定全交给大模型。
type JevStatus struct {
	Configured bool   `json:"configured"`
	Via        string `json:"via"`
	KeyHint    string `json:"key_hint"`
	OpenRouter string `json:"openrouter"`
}

// 密钥文件里 Jev 是一节：{"jev": {"api_key": "…"}}（和 internal/jev 读的一致，同百炼那一节）
const jevSection = "jev"

func (b ApplicationsBinding) JevStatus(ctx context.Context) (JevStatus, error) {
	if b.c.Jev == nil {
		return JevStatus{Via: jev.ViaOfficial}, nil
	}
	via, err := b.c.Jev.Via(ctx)
	if err != nil {
		return JevStatus{}, err
	}
	fields, err := b.c.Secrets.Read()
	if err != nil {
		return JevStatus{}, errors.New("读不到本机密钥文件")
	}
	var section struct {
		Key string `json:"api_key"`
	}
	_ = json.Unmarshal(fields[jevSection], &section)
	key := strings.TrimSpace(section.Key)
	hint := ""
	if len(key) > 4 {
		hint = "••••" + key[len(key)-4:]
	}
	account, _ := llm.FindOpenRouter(fields)
	return JevStatus{Configured: b.c.Jev.Configured(ctx), Via: via, KeyHint: hint, OpenRouter: account.Provider}, nil
}

// SetJevVia 选 Jev 走 TypeSafe 官方还是 OpenRouter；选完不能用时，网申级别 3 降回 1。
func (b ApplicationsBinding) SetJevVia(ctx context.Context, via string) (JevStatus, error) {
	if via != jev.ViaOfficial && via != jev.ViaOpenRouter {
		return JevStatus{}, errors.New("Jev 只能通过官方或 OpenRouter 调用")
	}
	raw, _ := json.Marshal(via)
	if err := b.c.DB.PutSetting(ctx, jev.ViaSetting, raw); err != nil {
		return JevStatus{}, err
	}
	if err := b.dropAutomatIfJevUnusable(ctx); err != nil {
		return JevStatus{}, err
	}
	return b.JevStatus(ctx)
}

// dropAutomatIfJevUnusable：Jev 按当前的路用不了时，网申级别 3 降回 1（没有 Jev 闸门不能自动提交）。
func (b ApplicationsBinding) dropAutomatIfJevUnusable(ctx context.Context) error {
	if b.c.Jev != nil && b.c.Jev.Configured(ctx) {
		return nil
	}
	levels, err := b.c.Applications.Automation(ctx)
	if err != nil || levels.Apply != apply.LevelAutomat {
		return err
	}
	levels.Apply = apply.LevelFill
	return b.c.Applications.SetAutomation(ctx, levels)
}

// SaveJevKey 把 key 写进 0600 的 secrets.json；不进数据库和日志，不调 Jev 校验（校验要花钱）。
func (b ApplicationsBinding) SaveJevKey(ctx context.Context, key string) (JevStatus, error) {
	key = strings.TrimSpace(key)
	if key == "" || len(key) > 512 || strings.ContainsAny(key, " \t\r\n") {
		return JevStatus{}, errors.New("这不像一个 Jev 密钥")
	}
	if err := b.c.Secrets.Update(func(fields map[string]json.RawMessage) error {
		section := map[string]json.RawMessage{}
		if raw := fields[jevSection]; len(raw) != 0 && json.Unmarshal(raw, &section) != nil {
			section = map[string]json.RawMessage{}
		}
		section["api_key"], _ = json.Marshal(key)
		raw, err := json.Marshal(section)
		fields[jevSection] = raw
		return err
	}); err != nil {
		return JevStatus{}, errors.New("无法保存 Jev 密钥")
	}
	return b.JevStatus(ctx)
}

// RemoveJevKey 删掉本机的官方 key；Jev 因此用不了时，网申级别 3 降回 1。
func (b ApplicationsBinding) RemoveJevKey(ctx context.Context) error {
	if err := b.c.Secrets.Update(func(fields map[string]json.RawMessage) error {
		delete(fields, jevSection)
		return nil
	}); err != nil {
		return errors.New("无法删除本机的 Jev 密钥")
	}
	return b.dropAutomatIfJevUnusable(ctx)
}

func (b ApplicationsBinding) AutomationSettings(ctx context.Context) (applications.AutomationSettings, error) {
	s, err := b.svc()
	if err != nil {
		return applications.AutomationSettings{}, err
	}
	return s.AutomationSettings(ctx)
}

func (b ApplicationsBinding) SetAutomation(ctx context.Context, levels apply.Automation) error {
	s, err := b.svc()
	if err != nil {
		return err
	}
	return s.SetAutomation(ctx, levels)
}

func (b ApplicationsBinding) Quota(ctx context.Context, kind string) (apply.Quota, error) {
	s, err := b.svc()
	if err != nil {
		return apply.Quota{}, err
	}
	return s.Quota(ctx, kind)
}

func (b ApplicationsBinding) SetQuota(ctx context.Context, kind string, limit int) error {
	s, err := b.svc()
	if err != nil {
		return err
	}
	return s.SetQuota(ctx, kind, limit)
}

func (b ApplicationsBinding) QueueCompanyRules(ctx context.Context, companyID int64, sourceURL, text string) (int64, error) {
	s, err := b.svc()
	if err != nil {
		return 0, err
	}
	return s.QueueCompanyRules(ctx, applications.RuleInput{CompanyID: companyID, SourceURL: sourceURL, Text: text})
}

func (b ApplicationsBinding) CompanyRules(ctx context.Context, companyID int64) (*applications.CompanyRules, error) {
	s, err := b.svc()
	if err != nil {
		return nil, err
	}
	return s.CompanyRules(ctx, companyID)
}

// 清除时三个值都应为空，避免输入未填完就误删旧记录。
func (b ApplicationsBinding) SetReferral(ctx context.Context, companyID int64, code, source string, expiresAt int64) error {
	s, err := b.svc()
	if err != nil {
		return err
	}
	if code == "" && source == "" && expiresAt == 0 {
		return s.SetReferral(ctx, companyID, nil)
	}
	return s.SetReferral(ctx, companyID, &applications.Referral{Code: code, Source: source, ExpiresAt: expiresAt})
}

func (b ApplicationsBinding) GetReferral(ctx context.Context, companyID int64) (*applications.Referral, error) {
	s, err := b.svc()
	if err != nil {
		return nil, err
	}
	return s.GetReferral(ctx, companyID)
}

// BeforeApply 是投之前的提醒（限投、锁定其他岗位、内推码快过期）。
func (b ApplicationsBinding) BeforeApply(ctx context.Context, jobID int64) ([]apply.Reminder, error) {
	s, err := b.svc()
	if err != nil {
		return nil, err
	}
	out, err := s.BeforeApply(ctx, jobID)
	if out == nil {
		out = []apply.Reminder{}
	}
	return out, err
}

// StartApply 是投递详情的「网申」：你点了就排一份网申任务（级别 1：填到提交前停下，由你点提交）。
func (b ApplicationsBinding) StartApply(ctx context.Context, id int64) error {
	s, err := b.svc()
	if err != nil {
		return err
	}
	d, err := s.Detail(ctx, id)
	if err != nil {
		return err
	}
	params, err := json.Marshal(apply.ApplyParams{ApplicationID: id, StartURL: d.URL})
	if err != nil {
		return err
	}
	_, err = b.c.Queue.Enqueue(ctx, tasks.Spec{Kind: apply.ApplyTask, Params: params, Platform: browser.PlatformOf(d.URL)})
	return err
}

// ---- 填表面板 ----

// applyPages 记着浏览器窗口里哪一页属于哪份网申，填表面板据此显示当前这份的进度。
type applyPages struct {
	mu    sync.Mutex
	pages map[browser.Page]int64
}

func (a *applyPages) set(p browser.Page, id int64) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.pages == nil {
		a.pages = map[browser.Page]int64{}
	}
	a.pages[p] = id
}

func (a *applyPages) drop(p browser.Page) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.pages, p)
}

func (a *applyPages) of(p browser.Page) int64 {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.pages[p]
}

// ApplyBinding 是填表面板的「Apply」。
type ApplyBinding struct{ c *core }

// ApplyPanel 是当前站点页的网申进度，加上岗位名给面板标题。
type ApplyPanel struct {
	applier.Progress
	Company string `json:"company"`
	Title   string `json:"title"`
}

// Current 是浏览器窗口当前这一页的网申；这一页不是网申时返回空。
func (b ApplyBinding) Current(ctx context.Context) (*ApplyPanel, error) {
	if b.c.Applier == nil || b.c.Browser == nil {
		return nil, nil
	}
	p := b.c.Browser.ActivePage()
	if p == nil {
		return nil, nil
	}
	id := b.c.applyPages.of(p)
	if id == 0 {
		return nil, nil
	}
	progress, err := b.c.Applier.Panel(ctx, id)
	if err != nil {
		return nil, err
	}
	out := &ApplyPanel{Progress: progress}
	if d, err := b.c.Applications.Detail(ctx, id); err == nil {
		out.Company, out.Title = d.Company, d.Title
	}
	return out, nil
}

func (b ApplyBinding) Resume(ctx context.Context, id int64) error { return b.c.Applier.Resume(ctx, id) }

func (b ApplyBinding) ApproveDomain(ctx context.Context, id int64, domain string) error {
	return b.c.Applier.ApproveDomain(ctx, id, domain)
}

// MarkSubmitted 是「我已提交」：打开确认卡（冻结 JD、简历和表单要你确认）。
func (b ApplyBinding) MarkSubmitted(ctx context.Context, id int64) (applier.Progress, error) {
	return b.c.Applier.MarkSubmitted(ctx, id)
}

// ConfirmSubmission 是「标为已投递」：冻结快照、记已投递。
func (b ApplyBinding) ConfirmSubmission(ctx context.Context, id int64) (applier.Progress, error) {
	return b.c.Applier.ConfirmSubmission(ctx, id)
}
