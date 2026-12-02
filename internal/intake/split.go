package intake

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strings"

	"cv/internal/core/llmcall"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const PromptVersion = "intake-split-v1"

//go:embed prompt/split-v1.md
var splitPrompt string

var splitSchema = json.RawMessage(`{
  "type": "object", "required": ["experiences", "registry"], "additionalProperties": false,
  "properties": {
    "experiences": {"type": "array", "maxItems": 200, "items": {
      "type": "object", "required": ["kind", "title", "claims"], "additionalProperties": false,
      "properties": {
        "kind": {"type": "string", "enum": ["work", "project", "award", "education"]},
        "title": {"type": "string", "minLength": 1},
        "org": {"type": "string"},
        "period": {"type": "string"},
        "claims": {"type": "array", "maxItems": 200, "items": {
          "type": "object", "required": ["label", "text"], "additionalProperties": false,
          "properties": {
            "label": {"type": "string", "minLength": 1, "maxLength": 100},
            "text": {"type": "string", "minLength": 1},
            "involvement": {"type": "string", "enum": ["", "lead", "member", "aware"]}
          }
        }}
      }
    }},
    "registry": {"type": "array", "maxItems": 200, "items": {
      "type": "object", "required": ["key", "value"], "additionalProperties": false,
      "properties": {
        "key": {"type": "string", "pattern": "^(profile\\.name|edu\\[[0-9]+\\]\\.(school|major|degree|start|end))$"},
        "value": {"type": "string", "minLength": 1}
      }
    }}
  }
}`)

var errMismatch = errors.New("切分结果和原文对不上")

type splitFailure string

func (e splitFailure) Error() string      { return string(e) }
func (e splitFailure) TaskReason() string { return string(e) }

func (s *Service) split(ctx context.Context, task tasks.Task) error {
	var params splitParams
	if err := json.Unmarshal([]byte(task.Params), &params); err != nil || params.ImportID <= 0 {
		return errors.New("缺少建档草稿编号")
	}
	row, err := s.read(ctx, params.ImportID)
	if err != nil {
		return err
	}
	if row.Status != "reading" {
		return nil
	}
	d, err := decodeDraft(row)
	if err != nil {
		return err
	}
	if d.SplitTaskID != 0 && d.SplitTaskID != task.ID {
		return nil
	}
	d, splitErr := s.splitSource(ctx, task, row, d, params.NameBytes)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	status, message := "draft", ""
	if splitErr != nil {
		status, message = "failed", splitErr.Error()
		d.Draft = profile.Draft{}
		d.NeedsName = errors.Is(splitErr, errNeedsName)
	}
	err = s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		current, err := importByID(ctx, q, row.ID)
		if err != nil {
			return nil, err
		}
		if current.Status != "reading" || current.Draft != row.Draft {
			return nil, nil
		}
		err = saveDraft(ctx, q, row.ID, d, status, message, s.deps.Now().UnixMilli())
		return []store.Change{{Table: "imports", ID: row.ID}}, err
	})
	if err != nil {
		return errors.New("无法保存切分结果")
	}
	if splitErr == nil {
		return nil
	}
	if s.deps.Log != nil {
		_ = s.deps.Log(ctx, task.TraceID, slog.LevelWarn, message)
	}
	if d.NeedsName {
		// 本次读取已结束；补填后会排入新任务，旧任务无需重试。
		return nil
	}
	return splitFailure(message)
}

func (s *Service) splitSource(ctx context.Context, task tasks.Task, row sqlitegen.Import, d draftState, nameBytes *[2]int) (draftState, error) {
	tasks.SetProgress(ctx, "正在读取和脱敏原文")
	text, err := s.readOriginal(row)
	if err != nil {
		return d, err
	}
	values, err := s.deps.Registry.Values(ctx)
	if err != nil {
		return d, errors.New("无法读取登记资料")
	}
	names := importNames(text, values, nameBytes)
	if len(names) == 0 && strings.TrimSpace(values["profile.name"]) == "" {
		return d, errNeedsName
	}
	scope := redact.Scope{Kind: redact.ScopeTask, ID: task.ID}
	session, err := s.deps.Caller.Session(ctx, scope)
	if err != nil {
		return d, errors.New("无法脱敏建档原文")
	}
	localMask, err := redact.NewLogMasker(ctx, s.deps.Registry, redact.Options{Names: names})
	if err != nil {
		return d, errors.New("无法脱敏建档原文")
	}
	// 通用模式没有覆盖未带标签的出生日期和微信号。
	var extra []*regexp.Regexp
	for _, key := range []string{"profile.birth_date", "profile.wechat"} {
		if value := strings.TrimSpace(values[key]); value != "" {
			extra = append(extra, nameVariant(value))
		}
	}
	private := func(value string) bool {
		if HasPrivateText(value) || localMask(value) != value {
			return true
		}
		for _, pattern := range extra {
			if pattern.MatchString(value) {
				return true
			}
		}
		return false
	}
	masked, err := maskImport(ctx, session, text, names, extra)
	if err != nil {
		return d, errors.New("无法脱敏建档原文")
	}

	tasks.SetProgress(ctx, "正在切分原文")
	var gateRan bool
	var rejection error
	_, err = s.deps.Caller.Call(ctx, llmcall.Request{
		Scope: scope, Background: true,
		Call: llm.CallRequest{
			Task: llm.TaskParseChat, TaskID: &task.ID, TraceID: task.TraceID,
			PromptVersion: PromptVersion, SystemPrompt: splitPrompt, OutputSchema: splitSchema,
			Messages: []llm.Message{{Role: llm.RoleUser, Parts: []llm.Part{{Text: masked}}}},
		},
		Gate: func(ctx context.Context, restored string) error {
			tasks.SetProgress(ctx, "正在逐条核对原文")
			gateRan = true
			d.Draft, d.Dropped, rejection = checkedDraft(text, restored, names, private)
			return rejection
		},
	})
	switch {
	case rejection != nil:
		return d, rejection
	case err != nil:
		return d, errors.New("无法切分原文：" + splitCallReason(err))
	case !gateRan:
		return d, errors.New("无法切分原文：未收到经过核对的切分结果")
	}
	return d, nil
}

func splitCallReason(err error) string {
	// 调用链还会附带存储和 SDK 错误；只提取可公开的原因，不能输出整条错误链。
	var provider *llm.ProviderError
	var invalid *llm.StructuredOutputError
	var incomplete *llm.IncompleteOutputError
	var blocked *llmcall.ProviderBlockedError
	var accounting *llm.AccountingError
	switch {
	case errors.As(err, &provider):
		return provider.Error()
	case errors.As(err, &invalid):
		return invalid.Error()
	case errors.As(err, &blocked):
		return (&llm.ProviderError{Provider: blocked.Provider, Kind: blocked.Kind}).Error()
	case errors.As(err, &incomplete):
		return incomplete.Error()
	case errors.As(err, &accounting):
		return "记录模型用量失败"
	case errors.Is(err, redact.ErrUnknownPlaceholder):
		return redact.ErrUnknownPlaceholder.Error()
	case errors.Is(err, context.DeadlineExceeded):
		return "模型调用超时"
	default:
		return "模型调用未完成，请检查模型配置后重试"
	}
}

func checkedDraft(text, output string, names []string, private func(string) bool) (profile.Draft, int, error) {
	var parsed profile.Draft
	if err := json.Unmarshal([]byte(output), &parsed); err != nil || parsed.Experiences == nil || parsed.Registry == nil {
		return profile.Draft{}, 0, errMismatch
	}
	total := len(parsed.Experiences) + len(parsed.Registry)
	claims := 0
	for _, x := range parsed.Experiences {
		claims += len(x.Claims)
	}
	if claims > maxClaims {
		return profile.Draft{}, 0, errClaims
	}
	total += claims

	match := newMatcher(text)
	draft := profile.Draft{Experiences: []profile.DraftExperience{}, Registry: []profile.DraftField{}}
	dropped, claimNum := 0, 0
	for n, x := range parsed.Experiences {
		x.Ref = fmt.Sprintf("x%d", n+1)
		x.Spans = nil
		if !matchExperience(match, &x, private) {
			dropped += 1 + len(x.Claims)
			continue
		}
		verified := make([]profile.DraftClaim, 0, len(x.Claims))
		for _, c := range x.Claims {
			label := strings.TrimSpace(c.Label)
			if label == "" || !validInvolvement(c.Involvement) || !safeFragment(c.Text, private) || !safeFragment(label, private) {
				dropped++
				continue
			}
			fragment, span := match.find(c.Text, true)
			if span == nil || !safeFragment(fragment, private) {
				dropped++
				continue
			}
			claimNum++
			verified = append(verified, profile.DraftClaim{
				Ref: fmt.Sprintf("c%d", claimNum), Label: label, Text: fragment, Span: span,
				Involvement: c.Involvement, HasMetric: hasMetric(fragment),
			})
		}
		x.Claims, x.Skip = verified, false
		draft.Experiences = append(draft.Experiences, x)
	}
	keys := make(map[string]bool)
	addField := func(key, fragment string, span *profile.Span) {
		keys[key] = true
		draft.Registry = append(draft.Registry, profile.DraftField{
			Ref: fmt.Sprintf("r%d", len(draft.Registry)+1), Key: key, Value: fragment, Span: span,
		})
	}
	for _, field := range parsed.Registry {
		def, index, ok := registryField(field.Key)
		if !ok || keys[field.Key] || (index < 0 && def.Key != "profile.name") || def.Key == "edu[].gpa" {
			dropped++
			continue
		}
		fragment, span := match.find(field.Value, false)
		switch {
		case span == nil:
		case def.Key == "profile.name" && matchesName(fragment, names):
			addField(field.Key, fragment, span)
			continue
		case index >= 0 && safeFragment(fragment, private):
			addField(field.Key, fragment, span)
			continue
		}
		dropped++
	}
	if dropped*2 > total {
		return profile.Draft{}, dropped, errMismatch
	}
	phone, email := contacts(text)
	for _, field := range []struct{ key, value string }{{"profile.phone", phone}, {"profile.email", email}} {
		if field.value == "" {
			continue
		}
		fragment, span := match.find(field.value, false)
		if span != nil {
			addField(field.key, fragment, span)
		}
	}
	return draft, dropped, nil
}

func matchExperience(match *matcher, x *profile.DraftExperience, private func(string) bool) bool {
	if !validKind(x.Kind) || strings.TrimSpace(x.Title) == "" {
		return false
	}
	for _, field := range []*string{&x.Title, &x.Org, &x.Period} {
		if *field == "" {
			continue
		}
		fragment, span := match.find(*field, false)
		if span == nil || !safeFragment(fragment, private) {
			return false
		}
		*field = fragment
		x.Spans = append(x.Spans, *span)
	}
	return true
}

func safeFragment(value string, private func(string) bool) bool {
	return !private(value) && !strings.ContainsAny(value, "⟦⟧")
}

func matchesName(value string, names []string) bool {
	for _, name := range names {
		if nameVariant(name).FindString(value) == value {
			return true
		}
	}
	return false
}
