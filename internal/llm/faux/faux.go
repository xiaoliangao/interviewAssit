// Package faux 提供可按顺序编排的模型响应，供助手循环验收。
package faux

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"

	"cv/internal/llm"
)

type Step struct {
	Check      func(llm.ProviderRequest) error
	Deltas     []string
	Parts      []llm.Part
	Usage      llm.TokenUsage
	StopReason string
	Wait       <-chan struct{}
	Err        error
}

type Provider struct {
	mu       sync.Mutex
	steps    []Step
	requests []llm.ProviderRequest
}

func New(steps ...Step) *Provider { return &Provider{steps: slices.Clone(steps)} }

func (provider *Provider) Requests() []llm.ProviderRequest {
	provider.mu.Lock()
	defer provider.mu.Unlock()
	return slices.Clone(provider.requests)
}

func (provider *Provider) Generate(ctx context.Context, request llm.ProviderRequest, emit func(string) error) (llm.ProviderResponse, error) {
	step, ok := provider.take(request)
	if !ok {
		return llm.ProviderResponse{}, errors.New("假模型的响应脚本已用完")
	}
	if step.Check != nil {
		if err := step.Check(request); err != nil {
			return llm.ProviderResponse{}, err
		}
	}
	result := llm.ProviderResponse{
		Message: llm.Message{Role: llm.RoleAssistant}, Usage: step.Usage,
		ReportedModel: request.Model.Model, StopReason: step.StopReason,
	}
	var text strings.Builder
	for _, delta := range step.Deltas {
		if err := ctx.Err(); err != nil {
			appendText(&result, text.String())
			return result, err
		}
		text.WriteString(delta)
		if emit != nil && delta != "" {
			if err := emit(delta); err != nil {
				appendText(&result, text.String())
				return result, err
			}
		}
	}
	appendText(&result, text.String())
	for _, part := range step.Parts {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		if part.Thinking != nil && part.Thinking.Model == (llm.ModelRef{}) {
			thought := *part.Thinking
			thought.Model = request.Model
			part.Thinking = &thought
		}
		result.Message.Parts = append(result.Message.Parts, part)
		if emit != nil && part.Text != "" {
			if err := emit(part.Text); err != nil {
				return result, err
			}
		}
	}
	if step.Wait != nil {
		select {
		case <-step.Wait:
		case <-ctx.Done():
			return result, ctx.Err()
		}
	}
	if err := ctx.Err(); err != nil {
		return result, err
	}

	switch err := step.Err.(type) {
	case *llm.ProviderError:
		resultErr := *err
		if resultErr.Provider == "" {
			resultErr.Provider = request.Model.Provider
		}
		return result, &resultErr
	case *llm.IncompleteOutputError:
		resultErr := *err
		if resultErr.Model == (llm.ModelRef{}) {
			resultErr.Model = request.Model
		}
		return result, &resultErr
	default:
		return result, err
	}
}

func (provider *Provider) take(request llm.ProviderRequest) (Step, bool) {
	provider.mu.Lock()
	defer provider.mu.Unlock()
	index := len(provider.requests)
	provider.requests = append(provider.requests, request)
	if index >= len(provider.steps) {
		return Step{}, false
	}
	return provider.steps[index], true
}

func appendText(result *llm.ProviderResponse, text string) {
	if text != "" {
		result.Message.Parts = append(result.Message.Parts, llm.Part{Text: text})
	}
}
