package llm

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptrace"
	"strings"
	"sync/atomic"
	"time"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

const maxServiceAttempts = 3

func (gateway *Gateway) Call(ctx context.Context, request CallRequest) (CallResult, error) {
	if err := ctx.Err(); err != nil {
		return CallResult{}, err
	}
	primary, fallback, err := gateway.Routing.Resolve(request.Task)
	if err != nil {
		return CallResult{}, err
	}
	schema, err := compileOutputSchema(request.OutputSchema)
	if err != nil {
		return CallResult{}, err
	}
	if schema != nil && len(request.Tools) > 0 {
		return CallResult{}, errors.New("结构化输出请求不能声明工具")
	}
	if request.MaxTokens < 0 {
		return CallResult{}, errors.New("模型输出 token 上限不能为负数")
	}

	var lastResult CallResult
	var lastError error
	attempt := 0
	structureRetried := false
	for _, model := range []ModelRef{primary, fallback} {
		if model == (ModelRef{}) {
			break
		}
		provider := gateway.Providers[model.Provider]
		if provider == nil {
			return lastResult, fmt.Errorf("模型服务商 %q 尚未配置", model.Provider)
		}
		history, change, err := prepareHistory(request.Messages, model, request.PreviousModel)
		if err != nil {
			return lastResult, err
		}
		backendRequest := ProviderRequest{
			Model: model, AboutYou: request.AboutYou, Messages: history,
			Tools: request.Tools, MaxTokens: request.MaxTokens,
		}
		serviceFailures := 0
		for {
			if err := ctx.Err(); err != nil {
				return lastResult, err
			}
			attempt++
			backendRequest.SystemPrompt = modelInstructions(request.SystemPrompt, request.OutputSchema, structureRetried)
			result, requestErr, retry := gateway.attempt(ctx, provider, backendRequest, request, change, attempt)
			lastResult, lastError = result, requestErr
			if requestErr == nil {
				if schema == nil {
					return result, nil
				}
				result.JSON, err = validateOutput(model, schema, result.Text())
				if err == nil || request.NoRetry || structureRetried {
					return result, err
				}
				structureRetried = true
				continue
			}
			if retry == nil {
				return result, requestErr
			}
			serviceFailures++
			if serviceFailures == maxServiceAttempts {
				break
			}
			base := gateway.RetryBase
			if base <= 0 {
				base = 500 * time.Millisecond
			}
			if err := waitRetry(ctx, max(base*time.Duration(serviceFailures), retry.RetryAfter)); err != nil {
				return result, err
			}
		}
	}
	return lastResult, lastError
}

func (gateway *Gateway) attempt(ctx context.Context, provider Provider, input ProviderRequest, request CallRequest, change *ModelChange, attempt int) (CallResult, error, *ProviderError) {
	var sentences *sentenceBuffer
	var stream func(string) error
	var published bool
	if request.OnSentence != nil && len(request.OutputSchema) == 0 {
		sentences = &sentenceBuffer{publish: func(text string) error {
			if err := ctx.Err(); err != nil {
				return err
			}
			sentence := Sentence{Attempt: attempt, Model: input.Model, Text: text}
			if request.Restorer != nil {
				sentence.Text, sentence.RestoreError = request.Restorer.Restore(text)
			}
			published = true
			return request.OnSentence(sentence)
		}}
		stream = func(delta string) error { return sentences.push(delta, false) }
	}
	// 请求头一旦写出，就无法保证服务商未收到请求；等应答时断线也不能重复计费。
	var writeStarted atomic.Bool
	markWritten := func() { writeStarted.Store(true) }
	sendCtx := httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{
		WroteHeaders: markWritten, GotFirstResponseByte: markWritten,
		WroteRequest: func(httptrace.WroteRequestInfo) { markWritten() },
	})
	response, requestErr := provider.Generate(sendCtx, input, stream)
	result := CallResult{
		ProviderResponse: response, Model: input.Model, ModelChange: change,
		PromptVersion: request.PromptVersion, Attempt: attempt,
	}
	if err := gateway.recordUsage(ctx, request, result); err != nil {
		return result, errors.Join(requestErr, &AccountingError{Err: err}), nil
	}
	if requestErr == nil && sentences != nil {
		requestErr = sentences.push("", true)
	}
	if err := ctx.Err(); err != nil {
		return result, err, nil
	}
	var serviceErr *ProviderError
	if !request.NoRetry && !published && errors.As(requestErr, &serviceErr) {
		switch serviceErr.Kind {
		case ErrorRateLimit, ErrorService:
			return result, requestErr, serviceErr
		case ErrorTransport:
			if !writeStarted.Load() && !response.Usage.Reported && len(response.Message.Parts) == 0 {
				return result, requestErr, serviceErr
			}
		}
	}
	return result, requestErr, nil
}

type localSchemasOnly struct{}

func (localSchemasOnly) Load(string) (any, error) {
	return nil, errors.New("结构化输出的 schema 只能引用自身或内置的元 schema")
}

func compileOutputSchema(raw json.RawMessage) (*jsonschema.Schema, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
	if err != nil {
		return nil, errors.New("结构化输出的 schema 不是有效的 JSON")
	}
	const resource = "urn:cv:model-output"
	compiler := jsonschema.NewCompiler()
	compiler.DefaultDraft(jsonschema.Draft2020)
	compiler.AssertFormat()
	compiler.UseLoader(localSchemasOnly{})
	if err := compiler.AddResource(resource, doc); err != nil {
		return nil, fmt.Errorf("无法加载结构化输出的 schema：%w", err)
	}
	compiled, err := compiler.Compile(resource)
	if err != nil {
		return nil, fmt.Errorf("结构化输出的 schema 无效：%w", err)
	}
	return compiled, nil
}

func modelInstructions(system string, raw json.RawMessage, retry bool) string {
	if len(raw) == 0 {
		return system
	}
	prefix := "只返回一个严格符合以下 JSON Schema 的 JSON 值。不要输出 Markdown 或其他文字。"
	if retry {
		prefix = "上一次输出未通过校验，请重新生成。" + prefix
	}
	return strings.TrimSpace(system + "\n\n" + prefix + "\n" + string(raw))
}

func validateOutput(model ModelRef, schema *jsonschema.Schema, text string) (json.RawMessage, error) {
	text = strings.TrimSpace(text)
	header, body, multiline := strings.Cut(text, "\n")
	switch strings.TrimSuffix(header, "\r") {
	case "```", "```json", "```JSON":
		if content, closed := strings.CutSuffix(body, "\n```"); multiline && closed {
			text = strings.TrimSpace(content)
		}
	}
	value, err := jsonschema.UnmarshalJSON(strings.NewReader(text))
	if err != nil {
		return nil, &StructuredOutputError{Model: model, Problem: "回答不是一个有效的 JSON 值"}
	}
	if err := schema.Validate(value); err != nil {
		outputErr := &StructuredOutputError{Model: model, Problem: "回答不符合请求的 JSON Schema"}
		var validation *jsonschema.ValidationError
		if errors.As(err, &validation) {
			outputErr.addLocations(validation.DetailedOutput())
		}
		return nil, outputErr
	}
	return json.RawMessage(text), nil
}
