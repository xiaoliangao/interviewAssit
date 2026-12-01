package page

import (
	"context"
	"errors"

	"cv/internal/browser"
)

// WithSources 保留操作闸门，换成本次表单的本机值和附件来源。
func (t *Tools) WithSources(values ValueSource, files FileSource) *Tools {
	deps := t.deps
	deps.Values, deps.Files = values, files
	return New(deps)
}

// NavigationLink 只读取原生链接的目标，调用方核对域名后才发起 GET。
func (t *Tools) NavigationLink(ctx context.Context, p browser.Page, ref ElemRef) (string, error) {
	if err := t.detect(ctx, p); err != nil {
		return "", err
	}
	frame, found, err := t.inspect(ctx, p, ref, false)
	if err != nil || !found.Exists {
		return "", err
	}
	var detail applyInspection
	err = t.run(ctx, p, frame, "apply-link", struct {
		Ref ElemRef `json:"ref"`
	}{ref}, &detail)
	return detail.URL, err
}

type applyInspection struct {
	URL          string `json:"url"`
	FrameVisible bool   `json:"frame_visible"`
}

// ApplyFrameVisible 判断同源嵌入链上是否有已隐藏的框架。
func (t *Tools) ApplyFrameVisible(ctx context.Context, p browser.Page, frame browser.FrameRef) (bool, error) {
	var detail applyInspection
	err := t.run(ctx, p, frame, "apply-link", struct {
		Frame bool `json:"frame"`
	}{true}, &detail)
	return detail.FrameVisible, err
}

// ObserveSubmission 启用被动监听，读取本页及已登记框架里的可信提交信号。
func (t *Tools) ObserveSubmission(ctx context.Context, p browser.Page) (bool, error) {
	return t.ObserveApplySubmission(ctx, p, "")
}

// ObserveApplySubmission 同时保留跨页待比较的字段编号。
func (t *Tools) ObserveApplySubmission(ctx context.Context, p browser.Page, token string) (bool, error) {
	docs, err := frames(ctx, p)
	if err != nil {
		return false, err
	}
	var observed bool
	for _, frame := range docs {
		var current bool
		if err := t.run(ctx, p, frame, "apply-submission", struct {
			Token string `json:"token,omitempty"`
		}{token}, &current); err != nil {
			return observed, err
		}
		observed = observed || current
	}
	return observed, nil
}

// ApplyClickAllowed 只读检查，沿用普通点击的提交保护。
func (t *Tools) ApplyClickAllowed(ctx context.Context, p browser.Page, ref ElemRef) (bool, error) {
	_, result, err := t.inspect(ctx, p, ref, true)
	return err == nil && result.Exists && result.Features != nil && !isSubmission(*result.Features), err
}

// ApplySubmitControl 复用普通点击的提交分类，避免把别的按钮交给 Submit。
func (t *Tools) ApplySubmitControl(ctx context.Context, p browser.Page, ref ElemRef) (bool, error) {
	_, result, err := t.inspect(ctx, p, ref, true)
	return err == nil && result.Exists && result.Features != nil && !result.Features.UnsafeLink &&
		isSubmission(*result.Features), err
}

// ApplyFileReadBack 在本机确认上传工具设置的定稿文件仍在控件里。
func (t *Tools) ApplyFileReadBack(ctx context.Context, p browser.Page, ref ElemRef) (bool, error) {
	frame, result, err := t.inspect(ctx, p, ref, false)
	if err != nil || !result.Exists {
		return false, errors.Join(err, ErrUnavailable)
	}
	var matched bool
	err = t.run(ctx, p, frame, "apply-submission", struct {
		File ElemRef `json:"file"`
	}{ref}, &matched)
	return matched, err
}

// TrackApplyField 只在隔离环境中记住刚刚读回的控件；持久记录只用不透明编号。
func (t *Tools) TrackApplyField(ctx context.Context, p browser.Page, ref ElemRef, token string, index int) error {
	frame, result, err := t.inspect(ctx, p, ref, false)
	if err != nil || !result.Exists {
		return errors.Join(err, ErrUnavailable)
	}
	var tracked bool
	err = t.run(ctx, p, frame, "apply-submission", struct {
		Ref   ElemRef `json:"ref"`
		Token string  `json:"token"`
		Index int     `json:"index"`
	}{ref, token, index}, &tracked)
	if err == nil && !tracked {
		return ErrUnsupported
	}
	return err
}

// ObservedApplyEdit 只读取可信提交时记录的变化标志，不回传控件内容。
func (t *Tools) ObservedApplyEdit(ctx context.Context, p browser.Page, token string, index int) (bool, error) {
	docs, err := frames(ctx, p)
	if err != nil {
		return false, err
	}
	for _, frame := range docs {
		var changed bool
		if err := t.run(ctx, p, frame, "apply-submission", struct {
			Token   string `json:"token"`
			Changed int    `json:"changed"`
		}{token, index}, &changed); err != nil || changed {
			return changed, err
		}
	}
	return false, nil
}
