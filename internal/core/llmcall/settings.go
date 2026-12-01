package llmcall

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"slices"
	"strings"
	"unicode"

	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/store"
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

type TaskView struct {
	Task        llm.Task     `json:"task"`
	Label       string       `json:"label"`
	DefaultTier llm.Tier     `json:"default_tier"`
	Tier        llm.Tier     `json:"tier"`
	Model       llm.ModelRef `json:"model"`
	Fallback    llm.ModelRef `json:"fallback"`
	MonthlyCNY  string       `json:"monthly_cny"`
}

type SettingsView struct {
	Providers  []ProviderView            `json:"providers"`
	Tiers      map[llm.Tier]llm.ModelRef `json:"tiers"`
	Tasks      []TaskView                `json:"tasks"`
	Prices     map[string]llm.Price      `json:"prices"`
	MonthlyCNY string                    `json:"monthly_cny"`
	// MonthlyUSDMicro 是本月按美元记、没有折算的花费（微美元；Jev、联网搜索；11-30 定：美元就记美元，不设汇率），
	// 不计入人民币的月度上限
	MonthlyUSDMicro int64  `json:"monthly_usd_micro"`
	LimitCNY        string `json:"limit_cny"`
}

type modelTask struct {
	task  llm.Task
	label string
	tier  llm.Tier
}

var modelTasks = []modelTask{
	{llm.TaskParseJob, "解析岗位描述", llm.TierFast},
	{llm.TaskParseMail, "解析邮件", llm.TierFast},
	{llm.TaskParseChat, "解析聊天", llm.TierFast},
	{llm.TaskReadWeb, "读网页后回答问题", llm.TierFast},
	{llm.TaskMemoryUpdate, "记忆更新", llm.TierFast},
	{llm.TaskScore, "打分", llm.TierFast},
	{llm.TaskInterviewNotes, "面经提炼", llm.TierStandard},
	{llm.TaskGreeting, "招呼语", llm.TierStandard},
	{llm.TaskAssessment, "能力评估", llm.TierStandard},
	{llm.TaskGitHubEvidence, "GitHub 要点提取", llm.TierStandard},
	{llm.TaskInterviewer, "面试官", llm.TierStandard},
	{llm.TaskApplier, "网申助手", llm.TierStandard},
	{llm.TaskBrief, "备面简报", llm.TierStandard},
	{llm.TaskResumeRewrite, "简历改写", llm.TierStrong},
	{llm.TaskResumeReview, "简历审稿", llm.TierStrong},
	{llm.TaskDebrief, "复盘", llm.TierStrong},
	{llm.TaskAssistant, "助手", llm.TierStrong},
	{llm.TaskAgentCompact, "压缩对话", llm.TierFast},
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
	prices, err := s.readPrices(ctx)
	if err != nil {
		return SettingsView{}, err
	}
	limit, err := s.readBudget(ctx)
	if err != nil {
		return SettingsView{}, err
	}
	start := monthStart(s.deps.Now())
	var rows []sqlitegen.MonthlyUsageByModelTaskRow
	var usd int64
	err = s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		var err error
		q := sqlitegen.New(tx)
		rows, err = q.MonthlyUsageByModelTask(ctx, sqlitegen.MonthlyUsageByModelTaskParams{
			MonthStart: start.UnixMilli(), MonthEnd: start.AddDate(0, 1, 0).UnixMilli(),
		})
		if err != nil {
			return nil, err
		}
		usd, err = q.MonthlyUnconvertedUSD(ctx, sqlitegen.MonthlyUnconvertedUSDParams{
			MonthStart: start.UnixMilli(), MonthEnd: start.AddDate(0, 1, 0).UnixMilli(),
		})
		return nil, err
	})
	if err != nil {
		return SettingsView{}, err
	}
	perTask := make(map[llm.Task]int64, len(rows))
	var total int64
	for _, row := range rows {
		perTask[llm.Task(row.Task)] = row.CostMicroCny
		if row.CostMicroCny > math.MaxInt64-total {
			return SettingsView{}, errors.New("本月模型花费超过可表示范围")
		}
		total += row.CostMicroCny
	}
	view := SettingsView{
		Providers: make([]ProviderView, 0, len(providers)), Tasks: make([]TaskView, 0, len(modelTasks)),
		Tiers: routing.Tiers, Prices: prices, MonthlyCNY: formatCNY(total), LimitCNY: formatCNY(limit),
	}
	view.MonthlyUSDMicro = usd
	for name, config := range providers {
		provider := ProviderView{Name: name, Kind: config.Kind, BaseURL: config.BaseURL, KeyHint: keyHint(config.APIKey)}
		if info, ok := blocked[name]; ok && !info.Recovered {
			provider.Blocked, provider.BlockKind, provider.BlockReason = true, info.Kind, providerReason(info.Kind)
		}
		view.Providers = append(view.Providers, provider)
	}
	slices.SortFunc(view.Providers, func(a, b ProviderView) int { return strings.Compare(a.Name, b.Name) })
	for _, tier := range []llm.Tier{llm.TierFast, llm.TierStandard, llm.TierStrong} {
		view.Tiers[tier] = routing.Tiers[tier]
	}
	for _, task := range modelTasks {
		route := routing.Tasks[task.task]
		view.Tasks = append(view.Tasks, TaskView{
			Task: task.task, Label: task.label, DefaultTier: task.tier, Tier: route.Tier,
			Model: route.Model, Fallback: route.Fallback, MonthlyCNY: formatCNY(perTask[task.task]),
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

func (settings *Settings) SetPrice(ctx context.Context, model llm.ModelRef, price *llm.Price) error {
	if model == (llm.ModelRef{}) || !validModel(model) {
		return errors.New("单价需要有效的服务商和型号")
	}
	if price != nil && !hasPrice(*price) {
		return errors.New("单价需要三位大写币种代码和四类非负价格")
	}
	s := settings.service
	s.mu.Lock()
	defer s.mu.Unlock()
	// 按原样读写别的条目：models.prices 里还有实时语音按模型名存的单价（带音频两项，见 internal/voice），
	// 按 llm.Price 读回再写会把音频单价丢掉
	prices := make(map[string]json.RawMessage)
	if err := s.readSetting(ctx, priceKey, &prices); err != nil {
		return err
	}
	if prices == nil {
		prices = make(map[string]json.RawMessage)
	}
	key := model.Provider + "/" + model.Model
	if price == nil {
		delete(prices, key)
	} else {
		raw, err := json.Marshal(*price)
		if err != nil {
			return err
		}
		prices[key] = raw
	}
	return s.putSetting(ctx, priceKey, prices)
}

func (settings *Settings) SetMonthlyBudget(ctx context.Context, cny float64) error {
	limit, err := budgetMicros(cny)
	if err != nil {
		return err
	}
	s := settings.service
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.deps.Now()
	spent, err := s.deps.DB.MonthlyUsage(ctx, now)
	if err != nil {
		return err
	}
	if err := s.putSetting(ctx, budgetKey, cny); err != nil {
		return err
	}
	if spent < limit {
		return s.deps.Withdrawer.Withdraw(context.WithoutCancel(ctx), budgetCardKey(now))
	}
	return nil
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
