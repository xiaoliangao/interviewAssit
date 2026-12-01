package main

// 设置 · 花费（11-30 补页面）：本月 usage 的汇总，一次取齐给页面画图。只读。
//   - 人民币和美元分开：cost_micro_cny 有值的算人民币；没有人民币值、按美元记的（Jev、联网搜索）算美元，
//     不折算（11-30 定：美元就记美元）；模型和语音调用没有金额的算单价未知（搜索、读网页免费的不算）。
//   - 四个系列：模型（kind llm，Jev 除外）、语音（speech）、搜索（search、fetch）、Jev（provider typesafe）。
//   - token 构成和缓存命中率只算模型调用（InputTokens 含缓存读写，见 llm.TokenUsage）。

import (
	"context"
	"database/sql"
	"sort"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/llm"
)

type SpendAmount struct {
	CNYMicro int64 `json:"cny_micro"`
	USDMicro int64 `json:"usd_micro"`
	Calls    int64 `json:"calls"`
	Unpriced int64 `json:"unpriced"`
}

type SpendGroup struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Kind  string `json:"kind"` // model / voice / search / jev
	SpendAmount
}

type SpendTokens struct {
	Uncached   int64 `json:"uncached"`
	CacheWrite int64 `json:"cache_write"`
	CacheRead  int64 `json:"cache_read"`
	Output     int64 `json:"output"`
}

// SpendSeries 是一天里某个系列的花费和 token（输入 + 输出）。
type SpendSeries struct {
	CNYMicro int64 `json:"cny_micro"`
	USDMicro int64 `json:"usd_micro"`
	Tokens   int64 `json:"tokens"`
}

type SpendDay struct {
	Day    int         `json:"day"`
	Model  SpendSeries `json:"model"`
	Voice  SpendSeries `json:"voice"`
	Search SpendSeries `json:"search"`
	Jev    SpendSeries `json:"jev"`
	Calls  int64       `json:"calls"`
	// 模型调用的输入 token 和其中命中缓存的部分，算当天的缓存命中率
	Input     int64 `json:"input"`
	CacheRead int64 `json:"cache_read"`
}

type SpendCall struct {
	At       int64  `json:"at"`
	Label    string `json:"label"`
	Kind     string `json:"kind"`
	Model    string `json:"model"`
	Tokens   int64  `json:"tokens"`
	CNYMicro *int64 `json:"cny_micro"`
	USDMicro *int64 `json:"usd_micro"`
}

type SpendMonth struct {
	Year   int          `json:"year"`
	Month  int          `json:"month"`
	Days   int          `json:"days"`  // 这个月有几天
	Today  int          `json:"today"` // 今天是几号
	Total  SpendAmount  `json:"total"`
	Tokens SpendTokens  `json:"tokens"`
	Tasks  []SpendGroup `json:"tasks"`
	Models []SpendGroup `json:"models"`
	Daily  []SpendDay   `json:"daily"`
	Recent []SpendCall  `json:"recent"`
}

// 不在模型任务表里的任务名（llmcall.TaskLabel 管模型任务）
var extraTaskLabels = map[string]string{
	string(llm.TaskExaminer):        "主考官",
	string(llm.TaskApplierPrecheck): "提交前检查",
	"voice.realtime":                "实时语音面试",
	"web.search":                    "联网搜索",
	"web.fetch":                     "读网页",
}

// Jev 记账用的任务名（internal/applier 调 Jev 时传的 task）
var jevTaskLabels = map[string]string{
	"applier.step":   "网申小决定",
	"applier.submit": "提交闸门",
}

func spendKind(kind, provider string) string {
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

func spendTaskLabel(kind, task string) string {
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

var spendProviderLabels = map[string]string{
	"typesafe":  "Jev",
	"bailian":   "百炼",
	"anysearch": "AnySearch",
	"deepseek":  "DeepSeek",
}

func spendModelLabel(series, provider, model string) string {
	name := provider
	if label, ok := spendProviderLabels[provider]; ok {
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
func (b SpendingBinding) Month(ctx context.Context) (SpendMonth, error) {
	now := time.Now()
	start := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, now.Location())
	end := start.AddDate(0, 1, 0)
	days := end.AddDate(0, 0, -1).Day()
	out := SpendMonth{Year: start.Year(), Month: int(start.Month()), Days: days, Today: now.Day(),
		Daily: make([]SpendDay, days), Tasks: []SpendGroup{}, Models: []SpendGroup{}, Recent: []SpendCall{}}
	for i := range out.Daily {
		out.Daily[i].Day = i + 1
	}
	tasks := map[string]*SpendGroup{}
	models := map[string]*SpendGroup{}
	add := func(a *SpendAmount, cny, usd sql.NullInt64, calls, unpriced int64) {
		a.CNYMicro += cny.Int64
		a.USDMicro += usd.Int64
		a.Calls += calls
		a.Unpriced += unpriced
	}
	group := func(m map[string]*SpendGroup, key, label, kind string) *SpendGroup {
		g, ok := m[key]
		if !ok {
			g = &SpendGroup{Key: key, Label: label, Kind: kind}
			m[key] = g
		}
		return g
	}

	err := b.c.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		// 按「哪类、哪个任务、哪家哪个型号、哪天」先在库里汇总，行数和本月用到的组合数一样多
		rows, err := tx.QueryContext(ctx, `SELECT kind, task, provider, coalesce(model, ''), created_at, count(*),
  coalesce(sum(input_tokens), 0), coalesce(sum(output_tokens), 0),
  coalesce(sum(cache_read_tokens), 0), coalesce(sum(cache_write_tokens), 0),
  sum(cost_micro_cny),
  sum(CASE WHEN cost_micro_cny IS NULL AND currency = 'USD' THEN cost_micro END),
  coalesce(sum(kind IN ('llm', 'speech') AND cost_micro_cny IS NULL AND (cost_micro IS NULL OR currency <> 'USD')), 0)
FROM usage WHERE created_at >= ? AND created_at < ?
GROUP BY kind, task, provider, model, strftime('%d', created_at / 1000, 'unixepoch', 'localtime')`,
			start.UnixMilli(), end.UnixMilli())
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var kind, task, provider, model string
			var at, calls, input, output, read, write, unpriced int64
			var cny, usd sql.NullInt64
			if err := rows.Scan(&kind, &task, &provider, &model, &at, &calls, &input, &output, &read, &write, &cny, &usd, &unpriced); err != nil {
				return err
			}
			series := spendKind(kind, provider)
			add(&out.Total, cny, usd, calls, unpriced)
			taskKey := series + ":" + task
			add(&group(tasks, taskKey, spendTaskLabel(series, task), series).SpendAmount, cny, usd, calls, unpriced)
			modelKey := series + ":" + provider + "/" + model
			add(&group(models, modelKey, spendModelLabel(series, provider, model), series).SpendAmount, cny, usd, calls, unpriced)

			day := time.UnixMilli(at).In(now.Location()).Day()
			if day < 1 || day > days {
				continue
			}
			d := &out.Daily[day-1]
			d.Calls += calls
			s := map[string]*SpendSeries{"model": &d.Model, "voice": &d.Voice, "search": &d.Search, "jev": &d.Jev}[series]
			s.CNYMicro += cny.Int64
			s.USDMicro += usd.Int64
			s.Tokens += input + output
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
  coalesce(input_tokens, 0) + coalesce(output_tokens, 0), currency, cost_micro, cost_micro_cny
FROM usage WHERE created_at >= ? AND created_at < ? ORDER BY created_at DESC, id DESC LIMIT 20`,
			start.UnixMilli(), end.UnixMilli())
		if err != nil {
			return err
		}
		defer recent.Close()
		for recent.Next() {
			var c SpendCall
			var kind, task, provider, currency string
			var raw, cny sql.NullInt64
			if err := recent.Scan(&c.At, &kind, &task, &provider, &c.Model, &c.Tokens, &currency, &raw, &cny); err != nil {
				return err
			}
			c.Kind = spendKind(kind, provider)
			c.Label = spendTaskLabel(c.Kind, task)
			if c.Model == "" {
				c.Model = spendModelLabel(c.Kind, provider, "")
			}
			switch {
			case cny.Valid:
				c.CNYMicro = &cny.Int64
			case raw.Valid && currency == "USD":
				c.USDMicro = &raw.Int64
			}
			out.Recent = append(out.Recent, c)
		}
		return recent.Err()
	})

	collect := func(m map[string]*SpendGroup) []SpendGroup {
		list := make([]SpendGroup, 0, len(m))
		for _, g := range m {
			list = append(list, *g)
		}
		// 人民币多的在前；同额按美元、次数
		sort.Slice(list, func(i, j int) bool {
			a, b := list[i], list[j]
			if a.CNYMicro != b.CNYMicro {
				return a.CNYMicro > b.CNYMicro
			}
			if a.USDMicro != b.USDMicro {
				return a.USDMicro > b.USDMicro
			}
			if a.Calls != b.Calls {
				return a.Calls > b.Calls
			}
			return a.Key < b.Key
		})
		return list
	}
	out.Tasks, out.Models = collect(tasks), collect(models)
	return out, err
}
