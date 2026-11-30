package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	"cv/internal/intake"
	"cv/internal/memory"
)

type memorySummary struct {
	SendForm      string        `json:"send_form"`
	Source        memory.Source `json:"source"`
	Status        memory.Status `json:"status"`
	EvidenceCount int           `json:"evidence_count"`
}

func sendingForm(m memory.Memory) string {
	if m.SendForm != "" {
		return m.SendForm
	}
	return m.Content
}

func memorySearch(ctx context.Context, a *Agent, in invocation) (toolOutput, error) {
	var args struct {
		Query string      `json:"query"`
		Attr  memory.Attr `json:"attr"`
		Limit int         `json:"limit"`
	}
	if err := json.Unmarshal(in.Args, &args); err != nil {
		return toolOutput{}, err
	}
	target, err := a.currentTarget(ctx)
	if err != nil {
		return toolOutput{}, err
	}
	query := memory.Query{Text: args.Query, Limit: args.Limit, Use: memory.UseAssistant, TargetID: target, At: a.deps.Now()}
	if args.Attr != "" {
		query.Attrs = []memory.Attr{args.Attr}
	}
	hits, err := a.deps.Memory.Search(ctx, query)
	if err != nil {
		return toolOutput{}, err
	}
	type result struct {
		memorySummary
		ID     int64       `json:"id"`
		FactID int64       `json:"fact_id"`
		Attr   memory.Attr `json:"attr"`
	}
	found := make([]result, 0, len(hits))
	ids := make([]int64, 0, len(hits))
	for _, hit := range hits {
		m := hit.Memory
		found = append(found, result{
			memorySummary: memorySummary{hit.Text, m.Source, m.Status, m.EvidenceCount},
			ID:            m.ID, FactID: m.FactID, Attr: m.Attr,
		})
		ids = append(ids, m.ID)
	}
	out, err := dataOutput(found)
	out.MemoryVersionIDs = ids
	return out, err
}

func memoryRead(ctx context.Context, a *Agent, in invocation) (toolOutput, error) {
	var args struct {
		ID int64 `json:"id"`
	}
	if err := json.Unmarshal(in.Args, &args); err != nil {
		return toolOutput{}, err
	}
	target, err := a.currentTarget(ctx)
	if err != nil {
		return toolOutput{}, err
	}
	detail, err := a.deps.Memory.Read(ctx, args.ID)
	if err != nil {
		return toolOutput{}, err
	}
	m := detail.Current
	if (m.TargetID != 0 && m.TargetID != target) || !slices.Contains(m.Uses, memory.UseAssistant) {
		return toolOutput{}, memory.ErrNotFound
	}
	quotes := make([]string, 0, len(detail.Evidence))
	for _, evidence := range detail.Evidence {
		if evidence.Quote != "" {
			quotes = append(quotes, evidence.Quote)
		}
	}
	out, err := dataOutput(struct {
		memorySummary
		Quotes []string `json:"quotes"`
	}{memorySummary{sendingForm(m), m.Source, m.Status, m.EvidenceCount}, quotes})
	out.MemoryVersionIDs = []int64{m.ID}
	return out, err
}

type memoryCommitArgs struct {
	Action    string      `json:"action"`
	Quote     string      `json:"quote"`
	FactID    int64       `json:"fact_id"`
	Attr      memory.Attr `json:"attr"`
	Scope     string      `json:"scope"`
	Content   *string     `json:"content"`
	SendForm  *string     `json:"send_form"`
	Condition *string     `json:"condition"`
	ValidFrom string      `json:"valid_from"`
	ValidTo   string      `json:"valid_to"`
}

type memoryUpdate struct {
	Text      string
	VersionID int64
	Status    string
}

var identityPlaceholder = regexp.MustCompile(`⟦(?:NAME|PHONE|EMAIL|ID|ADDRESS|ACCOUNT|MEETING)_[1-9][0-9]*⟧`)

func memoryCommit(ctx context.Context, a *Agent, in invocation) (toolOutput, error) {
	var args memoryCommitArgs
	if err := json.Unmarshal(in.Args, &args); err != nil {
		return toolOutput{}, err
	}
	if args.Action != "remember" && args.FactID == 0 {
		return toolOutput{}, errors.New("更正或忘掉记忆需要提供 fact_id")
	}
	if args.Action == "remember" && args.FactID != 0 {
		return toolOutput{}, errors.New("记新记忆时请省略 fact_id")
	}
	evidence, err := a.memoryEvidence(ctx, in, args.Quote)
	if err != nil {
		return toolOutput{}, err
	}
	s := a.deps.Memory
	var versionID int64
	if args.FactID != 0 {
		versionID, err = memoryFactVersion(ctx, s, args.FactID)
		if err != nil && !(args.Action == "forget" && errors.Is(err, memory.ErrNotFound)) {
			return toolOutput{}, err
		}
	}
	if args.Action == "forget" {
		if err := s.Forget(ctx, args.FactID, nil); err != nil {
			return toolOutput{}, err
		}
		return toolOutput{Text: "已忘掉指定记忆。", MemoryUpdate: &memoryUpdate{
			Text: "记忆更新：已忘掉指定记忆。", VersionID: versionID, Status: "forgotten",
		}}, nil
	}

	location := a.deps.Now().Location()
	from, err := memoryDate(args.ValidFrom, "valid_from", location)
	if err != nil {
		return toolOutput{}, err
	}
	to, err := memoryDate(args.ValidTo, "valid_to", location)
	if err != nil {
		return toolOutput{}, err
	}
	var target int64
	if args.Scope == "direction" {
		target, err = a.currentTarget(ctx)
		if err != nil {
			return toolOutput{}, err
		}
		if target == 0 {
			return toolOutput{}, errors.New("请先选择求职方向，或使用全局作用域")
		}
	}
	var outcome memory.Outcome
	for attempt := range 2 {
		w := memory.Write{FactID: args.FactID, Source: memory.Stated, Uses: []memory.Use{memory.UseAssistant}, Evidence: []memory.Evidence{evidence}}
		if args.Action == "update" {
			detail, err := s.Read(ctx, versionID)
			if err != nil {
				return toolOutput{}, err
			}
			m := detail.Current
			w.BaseVersion, w.Attr, w.TargetID = m.Version, m.Attr, m.TargetID
			w.Content, w.SendForm, w.Condition = m.Content, m.SendForm, m.Condition
			w.ValidFrom, w.ValidTo = m.ValidFrom, m.ValidTo
			if len(m.Uses) != 0 {
				w.Uses = m.Uses
			}
		}
		if args.Attr != "" {
			w.Attr = args.Attr
		}
		if args.Scope != "" {
			w.TargetID = target
		}
		if args.Content != nil {
			if *args.Content != w.Content {
				w.SendForm = ""
			}
			w.Content = *args.Content
		}
		if args.SendForm != nil {
			w.SendForm = *args.SendForm
		}
		if args.Condition != nil {
			w.Condition = *args.Condition
		}
		if from != nil {
			w.ValidFrom = from
		}
		if to != nil {
			w.ValidTo = to
		}
		for _, field := range []string{evidence.Quote, w.Content, w.SendForm, w.Condition} {
			if identityPlaceholder.MatchString(field) {
				return toolOutput{}, errors.New("身份和联系方式只用于登记，不能写入记忆")
			}
		}
		if _, known := memory.Attrs[w.Attr]; known && strings.TrimSpace(w.Content) == "" {
			return toolOutput{}, errors.New("记忆内容不能为空")
		}
		outcome, err = s.Commit(ctx, w, memory.Origin{Kind: "conversation", ID: in.ConversationID})
		if !errors.Is(err, memory.ErrStale) || args.Action != "update" || attempt == 1 {
			break
		}
	}
	if err != nil {
		return toolOutput{}, err
	}
	return memoryCommitResult(outcome), nil
}

func memoryFactVersion(ctx context.Context, s memory.Store, factID int64) (int64, error) {
	// 事实和版本各自编号。Read 只接受该事实上的版本编号。
	current, err := s.List(ctx, memory.ListFilter{})
	if err != nil {
		return 0, err
	}
	for _, m := range current {
		if m.FactID == factID {
			return m.ID, nil
		}
	}
	return 0, memory.ErrNotFound
}

func (a *Agent) memoryEvidence(ctx context.Context, in invocation, quote string) (memory.Evidence, error) {
	noQuote := errors.New("quote 必须来自本轮最近一条用户消息的原话")
	words := strings.Fields(quote)
	if in.UserItemID == 0 || len(words) == 0 {
		return memory.Evidence{}, noQuote
	}
	for i, word := range words {
		words[i] = regexp.QuoteMeta(word)
	}
	// 与 strings.Fields 使用相同的空白范围，并保留库中的实际原话片段。
	quotePattern, err := regexp.Compile(strings.Join(words, `[\s\p{Z}\x0b\x{85}]+`))
	if err != nil {
		return memory.Evidence{}, noQuote
	}
	rows, _, err := (transcript{db: a.deps.DB}).branch(ctx, in.ConversationID)
	if err != nil {
		return memory.Evidence{}, err
	}
	for i := len(rows) - 1; i >= 0; i-- {
		row := rows[i]
		if row.Kind != "user" {
			continue
		}
		if row.ID != in.UserItemID {
			break
		}
		matched := quotePattern.FindString(userText(row))
		if matched == "" {
			break
		}
		return memory.Evidence{
			SourceKind: "conversation_item", SourceRef: fmt.Sprintf("conversation_items/%d", row.ID),
			Quote: matched, At: time.UnixMilli(row.CreatedAt),
		}, nil
	}
	return memory.Evidence{}, noQuote
}

func memoryDate(text, field string, location *time.Location) (*time.Time, error) {
	if text == "" {
		return nil, nil
	}
	when, err := time.Parse(time.RFC3339, text)
	if err != nil {
		when, err = time.ParseInLocation("2006-01-02", text, location)
	}
	if err != nil {
		return nil, fmt.Errorf("%s 需要 YYYY-MM-DD 日期或 RFC3339 时间", field)
	}
	return &when, nil
}

func memoryCommitResult(outcome memory.Outcome) toolOutput {
	var result, update string
	switch outcome.Action {
	case "added":
		result = "已记住。"
		update = "已记住「" + sendingForm(outcome.Memory) + "」。"
	case "updated":
		result = "已更正记忆。"
		update = "已更正为「" + sendingForm(outcome.Memory) + "」。"
	case "unchanged":
		result = "记忆内容未变。"
		update = result
	case "disputed":
		result = "记忆有争议，等待确认。"
		update = result
	case "dropped":
		result = "这次没有写入记忆。"
	}
	if outcome.Reason != "" {
		result += " " + outcome.Reason
	}
	out := toolOutput{Text: result, ProposalID: outcome.ProposalID}
	if update != "" {
		out.MemoryUpdate = &memoryUpdate{Text: "记忆更新：" + update, VersionID: outcome.Memory.ID, Status: outcome.Action}
	}
	return out
}

func intakeDraftTool(str, id map[string]any) tool {
	items := map[string]any{
		"type": "array", "minItems": 1, "maxItems": 200,
		"items": map[string]any{
			"type": "object", "required": []any{"label", "text", "quote"}, "additionalProperties": false,
			"properties": map[string]any{
				"experience_id": id, "title": str, "org": str, "period": str, "label": str, "text": str, "quote": str,
				"kind":        map[string]any{"type": "string", "enum": []any{"work", "project", "award", "education"}},
				"involvement": map[string]any{"type": "string", "enum": []any{"lead", "member", "aware", ""}},
			},
		},
	}
	return tool{
		definition: definition("profile.draft", "把本轮用户说的经历或新数字加入待确认草稿。quote 引用本轮最新一条用户消息的原话，text 是其中连续的片段。所属经历使用 experience_id，或填写新经历的 kind、title 和已有依据的 org、period。身份和联系方式请在登记页填写，所有参数均不能含姓名、手机号、邮箱等身份信息。", map[string]any{"items": items}, []string{"items"}),
		modelOnly:  true, run: intakeDraft,
	}
}

func intakeDraft(ctx context.Context, a *Agent, in invocation) (toolOutput, error) {
	var args struct {
		Items []intake.ChatItem `json:"items"`
	}
	if err := json.Unmarshal(in.Args, &args); err != nil {
		return toolOutput{}, errors.New("无法读取草稿要点")
	}
	noQuote := errors.New("quote 必须来自本轮最近一条用户消息的原话")
	if in.UserItemID <= 0 || in.ConversationID <= 0 {
		return toolOutput{}, noQuote
	}
	rows, _, err := (transcript{db: a.deps.DB}).branch(ctx, in.ConversationID)
	if err != nil {
		return toolOutput{}, errors.New("无法读取本轮用户消息")
	}
	var current string
	for i := len(rows) - 1; i >= 0; i-- {
		if rows[i].Kind != "user" {
			continue
		}
		if rows[i].ID != in.UserItemID {
			break
		}
		current = userText(rows[i])
		break
	}
	if current == "" {
		return toolOutput{}, noQuote
	}
	session, err := a.deps.Caller.Session(ctx, scope(in.ConversationID))
	if err != nil {
		return toolOutput{}, errors.New("无法读取本轮用户消息")
	}
	for _, item := range args.Items {
		for _, value := range []string{item.Label, item.Text, item.Quote, item.Title, item.Org, item.Period} {
			if intake.HasPrivateText(value) {
				return toolOutput{}, errors.New("身份和联系方式请在资料的登记页填写")
			}
			masked, err := session.Mask(ctx, value)
			if err != nil {
				return toolOutput{}, errors.New("无法检查建档资料")
			}
			if identityPlaceholder.MatchString(masked) {
				return toolOutput{}, errors.New("身份和联系方式请在资料的登记页填写")
			}
		}
	}
	current, err = session.Restore(current)
	if err != nil {
		return toolOutput{}, errors.New("无法还原本轮用户消息")
	}
	count, err := intake.AppendChat(ctx, a.deps.DB, a.deps.Now(), in.ConversationID, current, args.Items)
	if err != nil {
		return toolOutput{}, err
	}
	return toolOutput{Text: fmt.Sprintf("已加入待确认，共 %d 条", count)}, nil
}
