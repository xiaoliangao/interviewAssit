package compact

import (
	"context"
	"embed"
	"errors"
	"fmt"
	"math"
	"strings"

	"cv/internal/core/llmcall"
	"cv/internal/llm"
	"cv/internal/llm/redact"
)

const (
	defaultKeepTokens      = 20_000
	defaultToolResultLimit = 2_000
	defaultPromptVersion   = "v1"
)

type Options struct {
	KeepTokens      int    // 保留原文的目标 token 数，非正数用默认值。
	ToolResultLimit int    // 每条工具结果送去总结的字符上限，非正数用默认值。
	PromptVersion   string // 对应 prompts 下已嵌入的提示词文件名（不含 .txt）。
}

//go:embed prompts/*.txt
var prompts embed.FS

type compactor struct {
	caller llmcall.Caller
	opts   Options
}

func New(caller llmcall.Caller, opts Options) Compactor {
	if opts.KeepTokens <= 0 {
		opts.KeepTokens = defaultKeepTokens
	}
	if opts.ToolResultLimit <= 0 {
		opts.ToolResultLimit = defaultToolResultLimit
	}
	if opts.PromptVersion == "" {
		opts.PromptVersion = defaultPromptVersion
	}
	return &compactor{caller: caller, opts: opts}
}

func (c *compactor) Compact(ctx context.Context, conversationID int64, items []Item, previous *Summary, focus string) (Summary, error) {
	if err := ctx.Err(); err != nil {
		return Summary{}, err
	}
	history, err := readHistory(items)
	if err != nil {
		return Summary{}, err
	}
	cut, turnStart := chooseCut(history, c.opts.KeepTokens)
	var previousSummary string
	if previous != nil {
		previousSummary = previous.Text
	}
	records := newRecordSet(previous)
	older := records.transcript(history[:turnStart], c.opts.ToolResultLimit)
	turnPrefix := records.transcript(history[turnStart:cut], c.opts.ToolResultLimit)
	if older == "" && turnPrefix == "" {
		return Summary{}, nil
	}

	if c.caller == nil {
		return Summary{}, errors.New("对话压缩缺少模型调用入口")
	}
	prompt, err := prompts.ReadFile("prompts/" + c.opts.PromptVersion + ".txt")
	if err != nil {
		return Summary{}, fmt.Errorf("没有嵌入版本为 %q 的对话压缩提示词", c.opts.PromptVersion)
	}
	var prefixSummary string
	if turnPrefix != "" {
		// 单轮在中间切开时，单独总结已压缩的那一段，再与较早的上下文合并。
		prefixSummary, err = c.summarize(ctx, conversationID, string(prompt), focus,
			inputSection{"这轮保留原文之前的记录", turnPrefix})
		if err != nil {
			return Summary{}, err
		}
	}
	body := prefixSummary
	if older != "" || previousSummary != "" {
		body, err = c.summarize(ctx, conversationID, string(prompt), focus,
			inputSection{"上一次的摘要", previousSummary},
			inputSection{"这次要压缩的较早记录", older},
			inputSection{"被切开的这轮前半段的摘要", prefixSummary})
		if err != nil {
			return Summary{}, err
		}
	}
	ids := records.sortedIDs()
	tokensBefore := estimateText(previousSummary)
	for _, item := range history {
		tokensBefore += min(item.tokens, math.MaxInt-tokensBefore)
	}
	return Summary{
		Text:         body + recordsMarkdown(ids),
		FirstKeptID:  items[cut].ID,
		TokensBefore: tokensBefore,
		Records:      ids,
	}, nil
}

type inputSection struct {
	heading string
	body    string
}

func (c *compactor) summarize(ctx context.Context, conversationID int64, prompt, focus string, sections ...inputSection) (string, error) {
	var input strings.Builder
	inputSection{"你为这次压缩指定的重点", focus}.appendTo(&input)
	for _, section := range sections {
		section.appendTo(&input)
	}
	schema, err := compiledSummarySchema()
	if err != nil {
		return "", err
	}
	res, err := c.caller.Call(ctx, llmcall.Request{
		Scope: redact.Scope{Kind: redact.ScopeConversation, ID: conversationID},
		Call: llm.CallRequest{
			Task:           llm.TaskAgentCompact,
			ConversationID: &conversationID,
			PromptVersion:  c.opts.PromptVersion,
			SystemPrompt:   prompt,
			OutputSchema:   summarySchema,
			Messages:       []llm.Message{{Role: llm.RoleUser, Parts: []llm.Part{{Text: input.String()}}}},
		},
	})
	if err != nil {
		return "", err
	}
	// 调用编排还原后的 JSON 只供显示，落库用已校验的脱敏消息。
	response := llm.ProviderResponse{Message: res.Masked}
	return renderSummary(schema, response.Text())
}

func (section inputSection) appendTo(input *strings.Builder) {
	if section.body != "" {
		fmt.Fprintf(input, "### %s\n%s\n\n", section.heading, section.body)
	}
}
