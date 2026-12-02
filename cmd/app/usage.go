package main

import (
	"context"
	"database/sql"
	"sort"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/llm"
)

type UsageBinding struct{ c *core }

type UsageGroup struct {
	Key    string `json:"key"`
	Label  string `json:"label"`
	Kind   string `json:"kind"` // model / voice / search / jev
	Calls  int64  `json:"calls"`
	Tokens int64  `json:"tokens"`
}

type UsageTokens struct {
	Uncached   int64 `json:"uncached"`
	CacheWrite int64 `json:"cache_write"`
	CacheRead  int64 `json:"cache_read"`
	Output     int64 `json:"output"`
}

type UsageSeries struct {
	Calls  int64 `json:"calls"`
	Tokens int64 `json:"tokens"`
}

type UsageDay struct {
	Day    int         `json:"day"`
	Model  UsageSeries `json:"model"`
	Voice  UsageSeries `json:"voice"`
	Search UsageSeries `json:"search"`
	Jev    UsageSeries `json:"jev"`
	Calls  int64       `json:"calls"`
	// 模型调用的输入 token 和其中命中缓存的部分，算当天的缓存命中率
	Input     int64 `json:"input"`
	CacheRead int64 `json:"cache_read"`
}

type UsageCall struct {
	At     int64  `json:"at"`
	Label  string `json:"label"`
	Kind   string `json:"kind"`
	Model  string `json:"model"`
	Tokens int64  `json:"tokens"`
}

type UsageMonth struct {
	Year   int          `json:"year"`
	Month  int          `json:"month"`
	Days   int          `json:"days"`  // 这个月有几天
	Today  int          `json:"today"` // 今天是几号
	Calls  int64        `json:"calls"`
	Tokens UsageTokens  `json:"tokens"` // 模型调用的 token 构成
	Tasks  []UsageGroup `json:"tasks"`
	Models []UsageGroup `json:"models"`
	Daily  []UsageDay   `json:"daily"`
	Recent []UsageCall  `json:"recent"`
}

// 不在模型任务表里的任务名（llmcall.TaskLabel 管模型任务）
var extraTaskLabels = map[string]string{
	string(llm.TaskExaminer):        "主考官",
	string(llm.TaskApplierPrecheck): "提交前检查",
	"voice.realtime":                "实时语音面试",
	"library.transcribe":            "录音转写",
	"web.search":                    "联网搜索",
	"web.fetch":                     "读网页",
}

// internal/applier 调 Jev 时传的任务名。
var jevTaskLabels = map[string]string{
	"applier.step":    "网申小决定",
	"applier.submit":  "提交闸门",
	"progress.triage": "邮件分拣",
}

func usageKind(kind, provider string) string {
	switch {
	case provider == "typesafe":
		return "jev"
	case kind == "speech":
		return "voice"
	case kind == "search" || kind == "fetch":
		return "search"
	}
	return "model"
}

func usageTaskLabel(kind, task string) string {
	if kind == "jev" {
		if label, ok := jevTaskLabels[task]; ok {
			return label + "（Jev）"
		}
		return task + "（Jev）"
	}
	if kind == "search" && task == "web.fetch" {
		return extraTaskLabels["web.fetch"]
	}
	if label := llmcall.TaskLabel(llm.Task(task)); label != "" {
		return label
	}
	if label, ok := extraTaskLabels[task]; ok {
		return label
	}
	return task
}

var usageProviderLabels = map[string]string{
	"typesafe":   "Jev",
	"bailian":    "百炼",
	"anysearch":  "AnySearch",
	"deepseek":   "DeepSeek",
	"openrouter": "OpenRouter",
}

func usageModelLabel(series, provider, model string) string {
	name := provider
	if label, ok := usageProviderLabels[provider]; ok {
		name = label
	}
	// 用模型服务商的 key 做的搜索（如 DeepSeek）和它的模型分开写
	if series == "search" && provider != "anysearch" {
		name += " 搜索"
	}
	if model == "" {
		return name
	}
	return name + " · " + model
}

// Month 汇总这个月（本机时区）的用量。
func (b UsageBinding) Month(ctx context.Context) (UsageMonth, error) {
	now := time.Now()
	start := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, now.Location())
	end := start.AddDate(0, 1, 0)
	days := end.AddDate(0, 0, -1).Day()
	out := UsageMonth{Year: start.Year(), Month: int(start.Month()), Days: days, Today: now.Day(),
		Daily: make([]UsageDay, days), Tasks: []UsageGroup{}, Models: []UsageGroup{}, Recent: []UsageCall{}}
	for i := range out.Daily {
		out.Daily[i].Day = i + 1
	}
	tasks := map[string]*UsageGroup{}
	models := map[string]*UsageGroup{}
	group := func(m map[string]*UsageGroup, key, label, kind string) *UsageGroup {
		g, ok := m[key]
		if !ok {
			g = &UsageGroup{Key: key, Label: label, Kind: kind}
			m[key] = g
		}
		return g
	}

	err := b.c.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		// 按「哪类、哪个任务、哪家哪个型号、哪天」先在库里汇总，行数和本月用到的组合数一样多
		rows, err := tx.QueryContext(ctx, `SELECT kind, task, provider, coalesce(model, ''), min(created_at), count(*),
  coalesce(sum(input_tokens), 0), coalesce(sum(output_tokens), 0),
  coalesce(sum(cache_read_tokens), 0), coalesce(sum(cache_write_tokens), 0)
FROM usage WHERE created_at >= ? AND created_at < ?
GROUP BY kind, task, provider, model, strftime('%d', created_at / 1000, 'unixepoch', 'localtime')`,
			start.UnixMilli(), end.UnixMilli())
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var kind, task, provider, model string
			var at, calls, input, output, read, write int64
			if err := rows.Scan(&kind, &task, &provider, &model, &at, &calls, &input, &output, &read, &write); err != nil {
				return err
			}
			series := usageKind(kind, provider)
			out.Calls += calls
			tokens := input + output
			taskGroup := group(tasks, series+":"+task, usageTaskLabel(series, task), series)
			taskGroup.Calls += calls
			taskGroup.Tokens += tokens
			modelGroup := group(models, series+":"+provider+"/"+model, usageModelLabel(series, provider, model), series)
			modelGroup.Calls += calls
			modelGroup.Tokens += tokens

			day := time.UnixMilli(at).In(now.Location()).Day()
			if day < 1 || day > days {
				continue
			}
			d := &out.Daily[day-1]
			d.Calls += calls
			s := map[string]*UsageSeries{"model": &d.Model, "voice": &d.Voice, "search": &d.Search, "jev": &d.Jev}[series]
			s.Calls += calls
			s.Tokens += tokens
			if series == "model" {
				d.Input += input
				d.CacheRead += read
				out.Tokens.Uncached += max(0, input-read-write)
				out.Tokens.CacheWrite += write
				out.Tokens.CacheRead += read
				out.Tokens.Output += output
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}

		recent, err := tx.QueryContext(ctx, `SELECT created_at, kind, task, provider, coalesce(model, ''),
  coalesce(input_tokens, 0) + coalesce(output_tokens, 0)
FROM usage WHERE created_at >= ? AND created_at < ? ORDER BY created_at DESC, id DESC LIMIT 20`,
			start.UnixMilli(), end.UnixMilli())
		if err != nil {
			return err
		}
		defer recent.Close()
		for recent.Next() {
			var c UsageCall
			var kind, task, provider string
			if err := recent.Scan(&c.At, &kind, &task, &provider, &c.Model, &c.Tokens); err != nil {
				return err
			}
			c.Kind = usageKind(kind, provider)
			c.Label = usageTaskLabel(c.Kind, task)
			if c.Model == "" {
				c.Model = usageModelLabel(c.Kind, provider, "")
			}
			out.Recent = append(out.Recent, c)
		}
		return recent.Err()
	})

	collect := func(m map[string]*UsageGroup) []UsageGroup {
		list := make([]UsageGroup, 0, len(m))
		for _, g := range m {
			list = append(list, *g)
		}
		sort.Slice(list, func(i, j int) bool {
			a, b := list[i], list[j]
			if a.Calls != b.Calls {
				return a.Calls > b.Calls
			}
			if a.Tokens != b.Tokens {
				return a.Tokens > b.Tokens
			}
			return a.Key < b.Key
		})
		return list
	}
	out.Tasks, out.Models = collect(tasks), collect(models)
	return out, err
}
