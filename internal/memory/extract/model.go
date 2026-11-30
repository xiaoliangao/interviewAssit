package extract

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/memory"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const (
	ExtractPromptVersion = "memory-extract-v1"
	UpdatePromptVersion  = "memory-update-v1"
)

//go:embed prompts/extract-v1.txt
var extractPrompt string

//go:embed prompts/update-v1.txt
var updatePrompt string

var extractSchema = func() json.RawMessage {
	attrs, _ := json.Marshal(slices.Sorted(maps.Keys(memory.Attrs)))
	return json.RawMessage(fmt.Sprintf(`{
	  "type":"object","additionalProperties":false,"required":["facts"],
	  "properties":{"facts":{"type":"array","items":{
	    "type":"object","additionalProperties":false,
	    "required":["attr","content","send_form","condition","valid_from","valid_to","why","scope","item_id","quote"],
	    "properties":{
	      "attr":{"type":"string","enum":%s},
	      "content":{"type":"string"},"send_form":{"type":"string"},"condition":{"type":"string"},
	      "valid_from":{"type":["string","null"]},"valid_to":{"type":["string","null"]},
	      "why":{"type":"string"},"scope":{"type":"string"},"item_id":{"type":"integer"},"quote":{"type":"string"}
	    }
	  }}}
	}`, attrs))
}()

var updateSchema = json.RawMessage(`{
  "type":"object","additionalProperties":false,"required":["decisions"],
  "properties":{"decisions":{"type":"array","items":{
    "type":"object","additionalProperties":false,"required":["id","action","fact_id"],
    "properties":{
      "id":{"type":"integer","minimum":1},
      "action":{"type":"string","enum":["add","update","unchanged"]},
      "fact_id":{"type":"integer","minimum":0}
    }
  }}}
}`)

type modelCall struct {
	conversationID int64
	taskID         int64
	traceID        string
}

func (call modelCall) request(version, prompt string, schema json.RawMessage, input []byte) llmcall.Request {
	req := llmcall.Request{
		Scope: redact.Scope{Kind: redact.ScopeTask}, Background: true,
		Call: llm.CallRequest{
			Task: llm.TaskMemoryUpdate, TraceID: call.traceID, PromptVersion: version,
			SystemPrompt: prompt, OutputSchema: schema,
			Messages: []llm.Message{{Role: llm.RoleUser, Parts: []llm.Part{{Text: string(input)}}}},
		},
	}
	if call.conversationID != 0 {
		req.Scope = redact.Scope{Kind: redact.ScopeConversation, ID: call.conversationID}
		req.Call.ConversationID = &call.conversationID
	}
	if call.taskID != 0 {
		req.Call.TaskID = &call.taskID
	}
	return req
}

type extractedFact struct {
	Attr      memory.Attr `json:"attr"`
	Content   string      `json:"content"`
	SendForm  string      `json:"send_form"`
	Condition string      `json:"condition"`
	ValidFrom string      `json:"valid_from"`
	ValidTo   string      `json:"valid_to"`
	Why       string      `json:"why"`
	Scope     string      `json:"scope"`
	ItemID    int64       `json:"item_id"`
	Quote     string      `json:"quote"`
}

type extractionOutput struct {
	Facts []extractedFact `json:"facts"`
}

type candidate struct {
	fact  Fact
	write memory.Write
}

func (e *Extractor) extractFacts(ctx context.Context, call modelCall, items []memory.TranscriptItem) ([]candidate, error) {
	var targets []sqlitegen.ExtractTargetsRow
	err := e.read(ctx, func(q *sqlitegen.Queries) error {
		var err error
		targets, err = q.ExtractTargets(ctx)
		return err
	})
	if err != nil {
		return nil, err
	}

	type targetInput struct {
		ID    int64  `json:"id"`
		Label string `json:"label"`
	}
	type messageInput struct {
		ItemID int64  `json:"item_id"`
		Text   string `json:"text"`
		Date   string `json:"date"`
	}
	now := e.deps.Now()
	input := struct {
		Today   string         `json:"today"`
		Targets []targetInput  `json:"targets"`
		Items   []messageInput `json:"items"`
	}{Today: now.Format(time.DateOnly), Targets: []targetInput{}}
	knownTargets := make(map[int64]bool, len(targets))
	for _, target := range targets {
		input.Targets = append(input.Targets, targetInput{ID: target.ID, Label: target.Name})
		knownTargets[target.ID] = true
	}
	itemsByID := make(map[int64]memory.TranscriptItem, len(items))
	local := now.Location()
	for _, item := range items {
		itemsByID[item.ID] = item
		input.Items = append(input.Items, messageInput{ItemID: item.ID, Text: item.Text, Date: item.At.In(local).Format(time.DateOnly)})
	}

	body, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	res, err := e.deps.Caller.Call(ctx, call.request(ExtractPromptVersion, extractPrompt, extractSchema, body))
	if err != nil {
		return nil, err
	}
	// 核对证据和身份占位符用脱敏回答，允许公司和学校等公开名称正常写入。
	masked := llm.ProviderResponse{Message: res.Masked}
	var raw, restored extractionOutput
	if json.Unmarshal([]byte(masked.Text()), &raw) != nil || json.Unmarshal(res.JSON, &restored) != nil ||
		raw.Facts == nil || len(raw.Facts) != len(restored.Facts) {
		return nil, errors.New("无法读取记忆抽取结果")
	}
	var facts []candidate
	for i, before := range raw.Facts {
		after := restored.Facts[i]
		item := itemsByID[before.ItemID]
		write, ok := admit(before, after, item, knownTargets, local)
		if !ok {
			continue
		}
		facts = append(facts, candidate{
			fact: Fact{
				ID: int64(i + 1), Content: write.Content, Condition: write.Condition,
				ValidFrom: before.ValidFrom, ValidTo: before.ValidTo,
			},
			write: write,
		})
	}
	return facts, nil
}

var privatePlaceholder = regexp.MustCompile(`(?i)⟦(NAME|PHONE|EMAIL|ID|ADDRESS|ACCOUNT|MEETING)_[0-9]+⟧`)

func containsPrivate(fields ...string) bool {
	for _, text := range fields {
		if privatePlaceholder.MatchString(text) || redact.MaskForLog(text) != text {
			return true
		}
	}
	return false
}

func admit(raw, restored extractedFact, item memory.TranscriptItem, targets map[int64]bool, local *time.Location) (memory.Write, bool) {
	_, known := memory.Attrs[raw.Attr]
	if !known || strings.TrimSpace(raw.Why) == "" || strings.TrimSpace(raw.Quote) == "" ||
		item.ID <= 0 || item.ID != raw.ItemID || !strings.Contains(item.Text, raw.Quote) ||
		strings.TrimSpace(raw.Content) == "" || containsPrivate(raw.Content, raw.SendForm, raw.Condition, raw.Quote, raw.Why) ||
		containsPrivate(restored.Content, restored.SendForm, restored.Condition) {
		return memory.Write{}, false
	}
	target, ok := targetID(raw.Scope, targets)
	if !ok {
		return memory.Write{}, false
	}
	from, okFrom := parseDate(raw.ValidFrom, local)
	to, okTo := parseDate(raw.ValidTo, local)
	if !okFrom || !okTo || (from != nil && to != nil && from.After(*to)) {
		return memory.Write{}, false
	}
	if to != nil {
		last := to.AddDate(0, 0, 1).Add(-time.Millisecond)
		to = &last
	}
	content := strings.TrimSpace(restored.Content)
	if content == "" {
		return memory.Write{}, false
	}
	return memory.Write{
		Attr: raw.Attr, TargetID: target, Condition: strings.TrimSpace(restored.Condition),
		Content: content, SendForm: strings.TrimSpace(restored.SendForm), Source: memory.Inferred,
		ValidFrom: from, ValidTo: to,
		Evidence: []memory.Evidence{{
			SourceKind: "conversation_item", SourceRef: fmt.Sprintf("conversation_items/%d", item.ID),
			Quote: raw.Quote, At: item.At,
		}},
	}, true
}

func targetID(scope string, targets map[int64]bool) (int64, bool) {
	scope = strings.TrimSpace(scope)
	if scope == "global" {
		return 0, true
	}
	value, ok := strings.CutPrefix(scope, "target:")
	if !ok {
		return 0, false
	}
	id, err := strconv.ParseInt(value, 10, 64)
	return id, err == nil && id > 0 && targets[id]
}

func parseDate(text string, local *time.Location) (*time.Time, bool) {
	if text == "" {
		return nil, true
	}
	value, err := time.ParseInLocation(time.DateOnly, text, local)
	return &value, err == nil && value.Format(time.DateOnly) == text
}

func queueModelError(err error) error {
	switch {
	case errors.Is(err, llmcall.ErrUnknownPrice):
		return llmcall.ErrUnknownPrice
	case errors.Is(err, llmcall.ErrBudgetExceeded):
		return llmcall.ErrBudgetExceeded
	}
	var blocked *llmcall.ProviderBlockedError
	if errors.As(err, &blocked) {
		return blocked
	}
	var provider *llm.ProviderError
	if errors.As(err, &provider) {
		switch provider.Kind {
		case llm.ErrorService, llm.ErrorRateLimit, llm.ErrorTransport:
			// 队列按 HTTP 5xx 或网络错误调度重试，模型层另用错误类别。
			return errors.Join(err, tasks.HTTPError(503))
		}
	}
	return err
}
