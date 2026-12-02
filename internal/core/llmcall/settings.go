package llmcall

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"

	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/store/sqlitegen"
)

type Settings struct{ service *Service }

// ProviderInput 只用于写入。读取返回 ProviderView。
type ProviderInput struct {
	Name    string           `json:"name"`
	Kind    llm.ProviderKind `json:"kind"`
	BaseURL string           `json:"base_url"`
	APIKey  string           `json:"api_key"`
}

type ProviderView struct {
	Name        string           `json:"name"`
	Kind        llm.ProviderKind `json:"kind"`
	BaseURL     string           `json:"base_url"`
	KeyHint     string           `json:"key_hint"`
	Blocked     bool             `json:"blocked"`
	BlockReason string           `json:"block_reason"`
	BlockKind   llm.ErrorKind    `json:"block_kind"`
}

// TaskView 是「按任务」的一行：Model 为空表示跟主模型。
type TaskView struct {
	Task         llm.Task     `json:"task"`
	Label        string       `json:"label"`
	Model        llm.ModelRef `json:"model"`
	Fallback     llm.ModelRef `json:"fallback"`
	MonthlyCalls int64        `json:"monthly_calls"`
}

type SettingsView struct {
	Providers []ProviderView `json:"providers"`
	// Main 是主模型（助手和所有任务默认用它），Fallback 是备用模型（可空）
	Main         llm.ModelRef `json:"main"`
	Fallback     llm.ModelRef `json:"fallback"`
	Tasks        []TaskView   `json:"tasks"`
	MonthlyCalls int64        `json:"monthly_calls"`
}

type modelTask struct {
	task  llm.Task
	label string
}

var modelTasks = []modelTask{
	{llm.TaskParseJob, "解析岗位描述"},
	{llm.TaskParseMail, "解析邮件"},
	{llm.TaskParseChat, "解析聊天"},
	{llm.TaskReadWeb, "读网页后回答问题"},
	{llm.TaskMemoryUpdate, "记忆更新"},
	{llm.TaskScore, "打分"},
	{llm.TaskInterviewNotes, "面经提炼"},
	{llm.TaskGreeting, "招呼语"},
	{llm.TaskAssessment, "能力评估"},
	{llm.TaskAbilityDraft, "起草能力标准"},
	{llm.TaskTargetRecommend, "整理相关方向"},
	{llm.TaskGitHubEvidence, "GitHub 要点提取"},
	{llm.TaskInterviewer, "面试官"},
	{llm.TaskApplier, "网申助手"},
	{llm.TaskBrief, "备面简报"},
	{llm.TaskResumeRewrite, "简历改写"},
	{llm.TaskResumeReview, "简历审稿"},
	{llm.TaskDebrief, "复盘"},
	{llm.TaskAssistant, "助手"},
	{llm.TaskAssistantTitle, "助手·命名"},
	{llm.TaskAssistantSuggest, "助手·推荐问题"},
	{llm.TaskAgentCompact, "压缩对话"},
}

func (s *Service) HasModelForTask(ctx context.Context, task llm.Task) (bool, error) {
	routing, err := s.readRouting(ctx)
	if err != nil {
		return false, err
	}
	_, _, err = routing.Resolve(task)
	return err == nil, nil
}

// TaskLabel 是设置里给任务起的名字（「解析岗位描述」「助手」……）；不在模型任务表里的返回空串。
func TaskLabel(task llm.Task) string {
	for _, t := range modelTasks {
		if t.task == task {
			return t.label
		}
	}
	return ""
}

func (settings *Settings) View(ctx context.Context) (SettingsView, error) {
	s := settings.service
	providers, err := s.readProviders()
	if err != nil {
		return SettingsView{}, err
	}
	blocked, err := s.readBlocked(ctx)
	if err != nil {
		return SettingsView{}, err
	}
	routing, err := s.readRouting(ctx)
	if err != nil {
		return SettingsView{}, err
	}
	start := monthStart(s.deps.Now())
	var rows []sqlitegen.MonthlyUsageByModelTaskRow
	err = s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		rows, err = sqlitegen.New(tx).MonthlyUsageByModelTask(ctx, sqlitegen.MonthlyUsageByModelTaskParams{
			MonthStart: start.UnixMilli(), MonthEnd: start.AddDate(0, 1, 0).UnixMilli(),
		})
		return err
	})

	if err != nil {
		return SettingsView{}, err
	}
	perTask := make(map[llm.Task]int64, len(rows))
	var total int64
	for _, row := range rows {
		perTask[llm.Task(row.Task)] = row.Calls
		total += row.Calls
	}
	view := SettingsView{
		Providers: make([]ProviderView, 0, len(providers)), Tasks: make([]TaskView, 0, len(modelTasks)),
		Main: routing.Main, Fallback: routing.Fallback, MonthlyCalls: total,
	}
	for name, config := range providers {
		provider := ProviderView{Name: name, Kind: config.Kind, BaseURL: config.BaseURL, KeyHint: keyHint(config.APIKey)}
		if info, ok := blocked[name]; ok && !info.Recovered {
			provider.Blocked, provider.BlockKind, provider.BlockReason = true, info.Kind, providerReason(info.Kind)
		}
		view.Providers = append(view.Providers, provider)
	}
	slices.SortFunc(view.Providers, func(a, b ProviderView) int { return strings.Compare(a.Name, b.Name) })
	if view.Main == (llm.ModelRef{}) {
		view.Main = routing.LegacyMain()
	}
	for _, task := range modelTasks {
		route := routing.Tasks[task.task]
		view.Tasks = append(view.Tasks, TaskView{
			Task: task.task, Label: task.label,
			Model: route.Model, Fallback: route.Fallback, MonthlyCalls: perTask[task.task],
		})
	}
	return view, nil
}

func keyHint(key string) string {
	chars := []rune(key)
	switch {
	case len(chars) == 0:
		return ""
	case len(chars) <= 4:
		return "••••"
	default:
		return "••••" + string(chars[len(chars)-4:])
	}
}

func (settings *Settings) SaveProvider(ctx context.Context, input ProviderInput) error {
	s := settings.service
	name := strings.TrimSpace(input.Name)
	if name == "" || strings.ContainsRune(name, '/') || strings.ContainsFunc(name, unicode.IsControl) {
		return errors.New("服务商名称不能为空，也不能含斜杠或控制字符")
	}
	baseURL := strings.TrimSpace(input.BaseURL)
	if err := llm.ConsoleAddressError(baseURL); err != nil {
		return err
	}
	// 验证类型与地址时让服务商适配器执行同一套检查，无需读取或发送密钥。
	if _, err := llm.NewProvider(name, llm.ProviderConfig{Kind: input.Kind, BaseURL: baseURL, APIKey: "validation"}, nil); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	var keyChanged, changed bool
	err := s.deps.Secrets.Update(func(fields map[string]json.RawMessage) error {
		providers, err := decodeProviders(fields["providers"])
		if err != nil {
			return err
		}
		old := providers[name]
		key := strings.TrimSpace(input.APIKey)
		if key == "" {
			key = old.APIKey
		}
		keyChanged = key != old.APIKey
		config := llm.ProviderConfig{Kind: input.Kind, BaseURL: baseURL, APIKey: key}
		changed = config != old
		providers[name] = config
		fields["providers"], err = json.Marshal(providers)
		return err
	})
	if err != nil {
		return err
	}
	if changed {
		s.providerEpoch[name]++
		delete(s.catalogs, name)
	}
	if !keyChanged {
		return nil
	}
	return s.recoverProviderLocked(context.WithoutCancel(ctx), name)
}

func (settings *Settings) DeleteProvider(ctx context.Context, name string) error {
	s := settings.service
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	err := s.deps.Secrets.Update(func(fields map[string]json.RawMessage) error {
		providers, err := decodeProviders(fields["providers"])
		if err != nil {
			return err
		}
		delete(providers, name)
		fields["providers"], err = json.Marshal(providers)
		return err
	})
	if err == nil {
		s.providerEpoch[name]++
		delete(s.catalogs, name)
	}
	return err
}

func validTier(tier llm.Tier) bool {
	return tier == llm.TierFast || tier == llm.TierStandard || tier == llm.TierStrong
}

func validModel(model llm.ModelRef) bool {
	return model == (llm.ModelRef{}) ||
		(strings.TrimSpace(model.Provider) == model.Provider && model.Provider != "" &&
			!strings.ContainsRune(model.Provider, '/') && strings.TrimSpace(model.Model) == model.Model && model.Model != "")
}

// SetMain 选主模型：助手和所有没单独指定的任务都用它。不能清空。
func (settings *Settings) SetMain(ctx context.Context, model llm.ModelRef) error {
	if model.Provider == "" || model.Model == "" || !validModel(model) {
		return errors.New("主模型需要选服务商和型号")
	}
	return settings.updateRouting(ctx, func(routing *llm.Routing) { routing.Main = model })
}

// SetFallbackModel 选备用模型（主模型的服务商不可用时接手）；传空的清掉。
func (settings *Settings) SetFallbackModel(ctx context.Context, model llm.ModelRef) error {
	if (model.Provider == "") != (model.Model == "") || !validModel(model) {
		return errors.New("备用模型需要选服务商和型号")
	}
	return settings.updateRouting(ctx, func(routing *llm.Routing) { routing.Fallback = model })
}

func (settings *Settings) updateRouting(ctx context.Context, change func(*llm.Routing)) error {
	s := settings.service
	s.mu.Lock()
	defer s.mu.Unlock()
	routing, err := s.readRouting(ctx)
	if err != nil {
		return err
	}
	change(&routing)
	return s.putSetting(ctx, routingKey, routing)
}

// SetTier 写旧版三档：只留给测试和没设主模型时的兜底，界面不再用。
func (settings *Settings) SetTier(ctx context.Context, tier llm.Tier, model llm.ModelRef) error {
	if !validTier(tier) || !validModel(model) {
		return errors.New("档位、服务商或型号无效")
	}
	s := settings.service
	s.mu.Lock()
	defer s.mu.Unlock()
	routing, err := s.readRouting(ctx)
	if err != nil {
		return err
	}
	if model == (llm.ModelRef{}) {
		delete(routing.Tiers, tier)
	} else {
		routing.Tiers[tier] = model
	}
	return s.putSetting(ctx, routingKey, routing)
}

func (settings *Settings) SetTask(ctx context.Context, task llm.Task, route llm.TaskRoute) error {
	if !slices.ContainsFunc(modelTasks, func(item modelTask) bool { return item.task == task }) {
		return errors.New("无法识别模型任务")
	}
	if (route.Tier != "" && !validTier(route.Tier)) || !validModel(route.Model) || !validModel(route.Fallback) {
		return errors.New("任务档位、服务商或型号无效")
	}
	s := settings.service
	s.mu.Lock()
	defer s.mu.Unlock()
	routing, err := s.readRouting(ctx)
	if err != nil {
		return err
	}
	if route == (llm.TaskRoute{}) {
		delete(routing.Tasks, task)
	} else {
		routing.Tasks[task] = route
	}
	return s.putSetting(ctx, routingKey, routing)
}

func (settings *Settings) RetryConnection(ctx context.Context, name, model string) error {
	s := settings.service
	if model == "" {
		blocked, err := s.readBlocked(ctx)
		if err != nil {
			return err
		}
		model = blocked[name].Model
	}
	if model == "" {
		routing, err := s.readRouting(ctx)
		if err != nil {
			return err
		}
		for _, task := range modelTasks {
			main, spare, err := routing.Resolve(task.task)
			if err != nil {
				continue
			}
			if main.Provider == name {
				model = main.Model
				break
			}
			if spare.Provider == name {
				model = spare.Model
				break
			}
		}
	}
	ref := llm.ModelRef{Provider: name, Model: model}
	if ref == (llm.ModelRef{}) || !validModel(ref) {
		return errors.New("测试连接需要服务商和型号")
	}
	_, err := s.call(ctx, Request{
		Scope: redact.Scope{Kind: redact.ScopeTask},
		Call: llm.CallRequest{Task: connectionTask, MaxTokens: 1, Messages: []llm.Message{
			{Role: llm.RoleUser, Parts: []llm.Part{{Text: "OK?"}}},
		}},
	}, ref)
	return err
}

// ProviderTest 是设置 · 模型「测试连接」的结果。
type ProviderTest struct {
	OK        bool     `json:"ok"`
	LatencyMs int64    `json:"latency_ms"`
	Listed    bool     `json:"listed"`            // 服务商提供了模型列表
	Models    []string `json:"models"`            // 模型列表，按字母排；不提供时为空
	Missing   []string `json:"missing,omitempty"` // 主模型、备用模型和任务里用到、但不在列表里的型号
	Message   string   `json:"message,omitempty"` // 失败原因
}

// TestProvider 先读服务商的模型列表（只用 key 鉴权，不花 token）。接口不提供列表（HTTP 404、405）时，
// 退回用这个服务商绑定的型号发一个 1 token 的请求；服务商之前被停用时也补发这一下，成功才解除停用。
func (settings *Settings) TestProvider(ctx context.Context, name string) (ProviderTest, error) {
	s := settings.service
	providers, err := s.readProviders()
	if err != nil {
		return ProviderTest{}, err
	}
	config, ok := providers[name]
	if !ok {
		return ProviderTest{}, fmt.Errorf("没有名为 %q 的服务商", name)
	}
	// 地址填成了控制台网址：不发请求，直接说正确的接口地址
	if err := llm.ConsoleAddressError(config.BaseURL); err != nil {
		return ProviderTest{Message: err.Error()}, nil
	}
	listCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	start := time.Now()
	catalog, err := s.modelCatalog(listCtx, name, config, true)
	models := catalog.IDs
	result := ProviderTest{LatencyMs: time.Since(start).Milliseconds(), Models: slices.Clone(models)}
	var providerErr *llm.ProviderError
	unlisted := errors.As(err, &providerErr) && (providerErr.Status == 404 || providerErr.Status == 405)
	if err != nil && !unlisted {
		result.Message = err.Error()
		return result, nil
	}
	result.Listed = err == nil
	blocked, err := s.readBlocked(ctx)
	if err != nil {
		return ProviderTest{}, err
	}
	if _, stopped := blocked[name]; stopped || !result.Listed {
		start = time.Now()
		if err := settings.RetryConnection(ctx, name, ""); err != nil {
			result.Message = err.Error()
			return result, nil
		}
		if !result.Listed {
			result.LatencyMs = time.Since(start).Milliseconds()
		}
	}
	result.OK = true
	if result.Listed {
		routing, err := s.readRouting(ctx)
		if err != nil {
			return ProviderTest{}, err
		}
		used := []llm.ModelRef{routing.Main, routing.Fallback}
		for _, ref := range routing.Tiers {
			used = append(used, ref)
		}
		for _, route := range routing.Tasks {
			used = append(used, route.Model, route.Fallback)
		}
		for _, ref := range used {
			if ref.Provider == name && ref.Model != "" && !slices.Contains(models, ref.Model) && !slices.Contains(result.Missing, ref.Model) {
				result.Missing = append(result.Missing, ref.Model)
			}
		}
		slices.Sort(result.Missing)
	}
	return result, nil
}

// ProviderModels 只读模型列表，给三档、任务里的型号输入框做候选；读不到返回错误，不退回发请求。
func (settings *Settings) ProviderModels(ctx context.Context, name string) ([]string, error) {
	providers, err := settings.service.readProviders()
	if err != nil {
		return nil, err
	}
	config, ok := providers[name]
	if !ok {
		return nil, fmt.Errorf("没有名为 %q 的服务商", name)
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	catalog, err := settings.service.modelCatalog(ctx, name, config, false)
	return slices.Clone(catalog.IDs), err
}
