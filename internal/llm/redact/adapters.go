package redact

import (
	"context"
	"errors"
	"strings"
)

// MaskForLog 只用通用模式，不创建或读取占位符对照表。
func MaskForLog(text string) string {
	return rules{}.maskLog(text)
}

// NewLogMasker 补上裸露的已登记姓名等身份字段，同时保持日志打码无状态。
func NewLogMasker(ctx context.Context, registry Registry, options Options) (func(string) string, error) {
	if registry == nil {
		return nil, errors.New("日志脱敏需要身份登记库")
	}
	values, err := registry.Values(ctx)
	if err != nil {
		return nil, redactError("读取日志脱敏的身份登记库失败", err)
	}
	return buildRules(values, options).maskLog, nil
}

func (r rules) maskLog(text string) string {
	matches := r.find(text, false, true)
	if len(matches) == 0 {
		return text
	}
	var out strings.Builder
	last := 0
	for _, match := range matches {
		out.WriteString(text[last:match.start])
		out.WriteString("[已脱敏]")
		last = match.end
	}
	out.WriteString(text[last:])
	return out.String()
}

// VoiceAdapter 适配语音原型的纯字符串接口。错误通过 report 上报。
type VoiceAdapter struct {
	mask    func(string) (string, error)
	restore func(string) (string, error)
	report  func(error)
}

// Voice 将脱敏和面试的生命周期绑定，report 可用于向本机报告错误。
func (s *Session) Voice(ctx context.Context, report func(error)) VoiceAdapter {
	return VoiceAdapter{
		mask:    func(text string) (string, error) { return s.Mask(ctx, text) },
		restore: s.Restore,
		report:  report,
	}
}

func (a VoiceAdapter) Mask(text string) string {
	if a.mask == nil {
		return "[脱敏失败]"
	}
	masked, err := a.mask(text)
	if err != nil {
		if a.report != nil {
			a.report(err)
		}
		// 旧接口无法返回错误，失败时不得继续传原文。
		return "[脱敏失败]"
	}
	return masked
}

func (a VoiceAdapter) Restore(text string) string {
	if a.restore == nil {
		return text
	}
	restored, err := a.restore(text)
	if err != nil && a.report != nil {
		a.report(err)
	}
	return restored
}
