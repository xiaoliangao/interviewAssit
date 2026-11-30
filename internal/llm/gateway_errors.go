package llm

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

type ErrorKind string

const (
	ErrorKey           ErrorKind = "invalid_key"
	ErrorBalance       ErrorKind = "insufficient_balance"
	ErrorRateLimit     ErrorKind = "rate_limit"
	ErrorService       ErrorKind = "service"
	ErrorContextLength ErrorKind = "context_length"
	ErrorRequest       ErrorKind = "request"
	ErrorTransport     ErrorKind = "transport"
)

type ProviderError struct {
	Provider   string
	Kind       ErrorKind
	Status     int
	RetryAfter time.Duration
}

func (err *ProviderError) Error() string {
	detail := map[ErrorKind]string{
		ErrorKey: "密钥无效", ErrorBalance: "余额或可用额度不足", ErrorRateLimit: "请求超出速率限制",
		ErrorService: "服务暂时不可用", ErrorContextLength: "上下文超过模型限制",
		ErrorRequest: "拒绝了模型请求", ErrorTransport: "模型连接中断",
	}[err.Kind]
	if err.Status != 0 {
		return fmt.Sprintf("模型服务商 %q %s（HTTP %d）", err.Provider, detail, err.Status)
	}
	return fmt.Sprintf("模型服务商 %q %s", err.Provider, detail)
}

func providerError(provider string, status int, code, message string, response *http.Response) *ProviderError {
	code = strings.ToLower(code)
	message = strings.ToLower(message)
	result := &ProviderError{Provider: provider, Status: status, Kind: ErrorRequest}
	switch {
	case status == 401, code == "invalid_api_key", code == "authentication_error", code == "invalidapikey",
		code == "invalid_api_key_provided":
		result.Kind = ErrorKey
	case status == 402, code == "insufficient_quota", code == "insufficient_balance", code == "billing_hard_limit_reached",
		code == "arrearage", code == "accountin_arrearage", strings.Contains(message, "credit balance is too low"):
		result.Kind = ErrorBalance
	case status == 413, code == "context_length_exceeded", strings.Contains(message, "prompt is too long"),
		strings.Contains(message, "maximum context length"), strings.Contains(message, "context window"):
		result.Kind = ErrorContextLength
	case status == 429, code == "rate_limit_error", code == "rate_limit_exceeded":
		result.Kind = ErrorRateLimit
	case status >= 500 && status < 600, code == "overloaded_error", code == "api_error", code == "server_error",
		code == "internal_server_error":
		result.Kind = ErrorService
	case status == 0 && code == "":
		result.Kind = ErrorTransport
	}
	if response != nil {
		result.RetryAfter = retryDelay(response.Header.Get("Retry-After"))
	}
	return result
}

func retryDelay(value string) time.Duration {
	if seconds, err := strconv.ParseUint(value, 10, 31); err == nil {
		return time.Duration(seconds) * time.Second
	}
	if deadline, err := http.ParseTime(value); err == nil {
		return max(time.Until(deadline), 0)
	}
	return 0
}

type StructuredOutputError struct {
	Model   ModelRef
	Problem string
}

func (err *StructuredOutputError) Error() string {
	return fmt.Sprintf("模型 %q/%q 的结构化输出不合格：%s", err.Model.Provider, err.Model.Model, err.Problem)
}

type IncompleteOutputError struct {
	Model  ModelRef
	Reason string
}

func (err *IncompleteOutputError) Error() string {
	return fmt.Sprintf("模型 %q/%q 的输出未完成（%s）", err.Model.Provider, err.Model.Model, err.Reason)
}

type AccountingError struct{ Err error }

func (err *AccountingError) Error() string { return "记录模型用量失败：" + err.Err.Error() }
func (err *AccountingError) Unwrap() error { return err.Err }

type sentenceError struct{ error }

func (err sentenceError) Unwrap() error { return err.error }

func waitRetry(ctx context.Context, delay time.Duration) error {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}
