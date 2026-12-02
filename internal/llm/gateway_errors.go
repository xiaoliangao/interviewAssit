package llm

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/santhosh-tekuri/jsonschema/v6"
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
	// Cause 是连接失败的具体原因（超时、域名解析、被拒绝……），只在 ErrorTransport 时有
	Cause string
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
	if err.Cause != "" {
		return fmt.Sprintf("模型服务商 %q %s：%s", err.Provider, detail, err.Cause)
	}
	return fmt.Sprintf("模型服务商 %q %s", err.Provider, detail)
}

// transportCause 把连接失败归成一句能看懂的原因；认不出的保留原文（只有地址，不含 key）。
func transportCause(err error) string {
	var dns *net.DNSError
	var netErr net.Error
	var unknownCA x509.UnknownAuthorityError
	var hostname x509.HostnameError
	var record tls.RecordHeaderError
	switch {
	case err == nil:
		return ""
	case errors.Is(err, context.DeadlineExceeded) || errors.As(err, &netErr) && netErr.Timeout():
		return "等待响应超时，请检查接口地址和网络"
	case errors.As(err, &dns):
		return "域名解析失败，请检查接口地址"
	case errors.Is(err, syscall.ECONNREFUSED):
		return "连接被拒绝"
	case errors.Is(err, syscall.EHOSTUNREACH) || errors.Is(err, syscall.ENETUNREACH):
		return "无法到达服务器，请检查网络"
	case errors.Is(err, syscall.ECONNRESET) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF):
		return "连接被对方断开"
	case errors.As(err, &unknownCA) || errors.As(err, &hostname) || errors.As(err, &record):
		return "证书或加密握手失败"
	}
	text := err.Error()
	if len(text) > 160 {
		text = text[:160] + "…"
	}
	return text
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
	Model     ModelRef
	Problem   string
	Locations []string
}

func (err *StructuredOutputError) Error() string {
	message := fmt.Sprintf("模型 %q/%q 的结构化输出不合格：%s", err.Model.Provider, err.Model.Model, err.Problem)
	if len(err.Locations) > 0 {
		message += "（" + strings.Join(err.Locations, "，") + "）"
	}
	return message
}

func (err *StructuredOutputError) addLocations(unit *jsonschema.OutputUnit) {
	for i := range unit.Errors {
		if len(err.Locations) == 3 {
			return
		}
		err.addLocations(&unit.Errors[i])
	}
	if unit.Error == nil {
		return
	}
	// 动态对象的键可能是姓名等原值，不能把这种路径写进日志。
	pointer := unit.InstanceLocation
	for _, dynamic := range []string{"/additionalProperties/", "/patternProperties/", "/unevaluatedProperties/"} {
		if strings.Contains(unit.KeywordLocation, dynamic) {
			pointer = ""
			break
		}
	}
	if pointer == "" {
		pointer = `""` // 根节点的 JSON 指针是空串。
	}
	if rule := unit.Error.Kind.KeywordPath(); len(rule) > 0 {
		err.Locations = append(err.Locations, pointer+": "+rule[0])
	}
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
