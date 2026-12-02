package main

import (
	"errors"

	"cv/internal/llm/sentlog"
)

// PrivacyBinding 给「设置 · 隐私」的最近发送记录（PRIV-09）。
type PrivacyBinding struct{ c *core }

// SentRow 是一条发送记录加上界面要显示的中文任务名和服务商名。
type SentRow struct {
	At            int64          `json:"at"`
	Task          string         `json:"task"`
	TaskLabel     string         `json:"task_label"`
	Provider      string         `json:"provider"`
	ProviderLabel string         `json:"provider_label"`
	Model         string         `json:"model"`
	Replacements  int            `json:"replacements"`
	InputTokens   *int64         `json:"input_tokens"`
	OutputTokens  *int64         `json:"output_tokens"`
	Parts         []sentlog.Part `json:"parts"`
}

func (b PrivacyBinding) SentLog(limit int) ([]SentRow, error) {
	if b.c == nil || b.c.Models == nil {
		return nil, errors.New("模型发送记录尚未就绪")
	}
	records, err := b.c.Models.SentLog().Recent(limit)
	if err != nil {
		return nil, err
	}
	rows := make([]SentRow, 0, len(records))
	for _, r := range records {
		// Jev 走 OpenRouter 时服务商不是 typesafe，按任务名认
		kind := "model"
		if _, ok := jevTaskLabels[r.Task]; ok || r.Provider == "typesafe" {
			kind = "jev"
		}
		provider := r.Provider
		if label, ok := usageProviderLabels[provider]; ok {
			provider = label
		}
		rows = append(rows, SentRow{
			At: r.At, Task: r.Task, TaskLabel: usageTaskLabel(kind, r.Task),
			Provider: r.Provider, ProviderLabel: provider, Model: r.Model,
			Replacements: r.Replacements, InputTokens: r.InputTokens, OutputTokens: r.OutputTokens,
			Parts: r.Parts,
		})
	}
	return rows, nil
}
