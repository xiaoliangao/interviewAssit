// Package page 在隔离环境操作通用招聘页面。
package page

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strings"
	"time"

	"cv/internal/browser"
	"cv/pagescripts"
)

type ElemRef string

type ValueRef struct {
	Key string `json:"key"`
}

type FileRef struct {
	ID int64 `json:"id"`
}

type JobFieldKind string

const (
	JobTitle   JobFieldKind = "title"
	JobCompany JobFieldKind = "company"
	JobCity    JobFieldKind = "city"
)

type JobField struct {
	Kind  JobFieldKind `json:"kind"`
	Value string       `json:"value"`
}

// ValueSource 从本机登记库读取键和值，供填写和清洗页面使用。
type ValueSource interface {
	Values(ctx context.Context) (map[string]string, error)
}

// FileSource 从本机附件库读取指定文件。
type FileSource interface {
	File(ctx context.Context, id int64) (name string, pdf []byte, err error)
}

type Deps struct {
	Gate   browser.Gate
	Values ValueSource
	Files  FileSource
	Now    func() time.Time
	Log    *slog.Logger
}

type Tools struct {
	deps Deps
}

func New(deps Deps) *Tools {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	return &Tools{deps: deps}
}

var (
	ErrValueMissing = errors.New("登记库中没有对应的键")
	ErrValueRef     = errors.New("需要登记库键")
	ErrFileRef      = errors.New("需要有效的附件编号")
	ErrJobField     = errors.New("搜索只接受当前岗位的名称、公司或城市")
	ErrUnavailable  = errors.New("页面元素已不可用，请刷新快照")
	ErrUnsupported  = errors.New("页面控件不支持这项操作")
	ErrUnmatched    = errors.New("页面控件没有唯一匹配的值")
)

type operationError struct {
	message string
	cause   error
}

func (e operationError) Error() string { return e.message }
func (e operationError) Unwrap() error { return e.cause }

func (t *Tools) wait(ctx context.Context, p browser.Page) error {
	if t.deps.Gate == nil {
		return errors.New("页面操作闸门未配置")
	}
	return t.deps.Gate.Wait(ctx, p.Platform())
}

// Navigate 加载页面后立即检查挡路提示。
func (t *Tools) Navigate(ctx context.Context, p browser.Page, url string) error {
	if err := t.wait(ctx, p); err != nil {
		return err
	}
	if err := p.Navigate(ctx, url); err != nil {
		return err
	}
	return t.detect(ctx, p)
}

func (t *Tools) run(ctx context.Context, p browser.Page, frame browser.FrameRef, name string, input, result any) error {
	script := pagescripts.Script("page/" + name)
	raw, err := p.Eval(ctx, frame, script.Body, input)
	if err != nil {
		// 系统引擎的错误可能附有网页文字或传入值。
		return operationError{"运行页面脚本失败：" + name, err}
	}
	if err := script.Decode(raw, result); err != nil {
		if t.deps.Log != nil {
			t.deps.Log.LogAttrs(ctx, slog.LevelDebug, "页面脚本结果不合格",
				slog.String("script", name), slog.Time("checked_at", t.deps.Now()))
		}
		return fmt.Errorf("%s: %w", name, browser.ErrScriptResult)
	}
	return nil
}

func frames(ctx context.Context, p browser.Page) ([]browser.FrameRef, error) {
	reported, err := p.Frames(ctx)
	if err != nil {
		return nil, err
	}
	result := []browser.FrameRef{""}
	seen := map[browser.FrameRef]bool{"": true}
	for _, frame := range reported {
		if !seen[frame.Ref] {
			result = append(result, frame.Ref)
			seen[frame.Ref] = true
		}
	}
	return result, nil
}

var elemRefPattern = regexp.MustCompile(`^e[1-9][0-9]{0,15}$`)

type inspection struct {
	Exists   bool           `json:"exists"`
	Features *clickFeatures `json:"features"`
}

func (t *Tools) inspect(ctx context.Context, p browser.Page, ref ElemRef, click bool) (browser.FrameRef, inspection, error) {
	if !elemRefPattern.MatchString(string(ref)) {
		return "", inspection{}, nil
	}
	docs, err := frames(ctx, p)
	if err != nil {
		return "", inspection{}, err
	}
	for _, frame := range docs {
		var result inspection
		input := struct {
			Ref   ElemRef `json:"ref"`
			Click bool    `json:"click"`
		}{ref, click}
		if err := t.run(ctx, p, frame, "inspect", input, &result); err != nil {
			return "", inspection{}, err
		}
		if result.Exists {
			return frame, result, nil
		}
	}
	return "", inspection{}, nil
}

func notClicked(reason string) error {
	return fmt.Errorf("%w（%s）", browser.ErrNotClicked, reason)
}

func (t *Tools) afterChange(ctx context.Context, p browser.Page, err error) error {
	if blocked := t.detect(ctx, p); blocked != nil {
		if err != nil {
			return errors.Join(blocked, err)
		}
		return blocked
	}
	return err
}

var valueKey = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z_][A-Za-z0-9_-]*|\[(?:0|[1-9][0-9]*)\])*$`)

func (t *Tools) values(ctx context.Context) (map[string]string, error) {
	if t.deps.Values == nil {
		return nil, errors.New("未配置本机登记库")
	}
	values, err := t.deps.Values.Values(ctx)
	if err != nil {
		return nil, operationError{"读取本机登记库失败", err}
	}
	return values, nil
}

func (t *Tools) value(ctx context.Context, ref ValueRef) (string, error) {
	if len(ref.Key) > 128 || !valueKey.MatchString(ref.Key) {
		return "", ErrValueRef
	}
	values, err := t.values(ctx)
	if err != nil {
		return "", err
	}
	value, ok := values[ref.Key]
	if !ok {
		return "", ErrValueMissing
	}
	return value, nil
}

func (t *Tools) Fill(ctx context.Context, p browser.Page, ref ElemRef, v ValueRef) error {
	if err := t.wait(ctx, p); err != nil {
		return err
	}
	value, err := t.value(ctx, v)
	if err != nil {
		return err
	}
	date, month := dateFormats(value)
	return t.writeValue(ctx, p, ref, value, date, month, false)
}

func (t *Tools) Search(ctx context.Context, p browser.Page, ref ElemRef, q JobField) error {
	if err := t.wait(ctx, p); err != nil {
		return err
	}
	switch q.Kind {
	case JobTitle, JobCompany, JobCity:
	default:
		return ErrJobField
	}
	value := strings.TrimSpace(q.Value)
	if value == "" || len(value) > 512 || strings.ContainsAny(value, "\x00\r\n") {
		return ErrJobField
	}
	return t.writeValue(ctx, p, ref, value, "", "", true)
}

func (t *Tools) writeValue(ctx context.Context, p browser.Page, ref ElemRef, value, date, month string, search bool) error {
	if err := t.detect(ctx, p); err != nil {
		return err
	}
	frame, result, err := t.inspect(ctx, p, ref, false)
	if err != nil {
		return err
	}
	if !result.Exists {
		return ErrUnavailable
	}
	input := struct {
		Ref    ElemRef `json:"ref"`
		Value  string  `json:"value"`
		Date   string  `json:"date"`
		Month  string  `json:"month"`
		Search bool    `json:"search"`
	}{ref, value, date, month, search}
	var status string
	err = t.run(ctx, p, frame, "fill", input, &status)
	if err == nil {
		err = changeStatus(status)
	}
	return t.afterChange(ctx, p, err)
}

func (t *Tools) Upload(ctx context.Context, p browser.Page, ref ElemRef, f FileRef) error {
	if err := t.wait(ctx, p); err != nil {
		return err
	}
	if f.ID <= 0 || t.deps.Files == nil {
		return ErrFileRef
	}
	if err := t.detect(ctx, p); err != nil {
		return err
	}
	frame, result, err := t.inspect(ctx, p, ref, false)
	if err != nil {
		return err
	}
	if !result.Exists {
		return ErrUnavailable
	}
	name, bytes, err := t.deps.Files.File(ctx, f.ID)
	if err != nil {
		return operationError{"读取本机 PDF 附件失败", err}
	}
	pdf, err := pagescripts.NewPDFInput("", name, bytes)
	if err != nil {
		return err
	}
	input := struct {
		Ref ElemRef `json:"ref"`
		pagescripts.PDFInput
	}{ref, pdf}
	var status string
	err = t.run(ctx, p, frame, "upload", input, &status)
	if err == nil {
		err = changeStatus(status)
	}
	return t.afterChange(ctx, p, err)
}

func changeStatus(status string) error {
	switch status {
	case "filled", "uploaded":
		return nil
	case "unavailable":
		return ErrUnavailable
	case "unsupported":
		return ErrUnsupported
	case "unmatched":
		return ErrUnmatched
	default:
		return browser.ErrScriptResult
	}
}

func (t *Tools) Detect(ctx context.Context, p browser.Page) error {
	if err := t.wait(ctx, p); err != nil {
		return err
	}
	return t.detect(ctx, p)
}

func (t *Tools) detect(ctx context.Context, p browser.Page) error {
	docs, err := frames(ctx, p)
	if err != nil {
		return err
	}
	for _, frame := range docs {
		var signal struct {
			Kind   string `json:"kind"`
			Detail string `json:"detail"`
		}
		if err := t.run(ctx, p, frame, "detect", nil, &signal); err != nil {
			return err
		}
		if signal.Kind != "" {
			return &browser.BlockedError{Platform: p.Platform(), Kind: signal.Kind, Detail: signal.Detail}
		}
	}
	return nil
}
