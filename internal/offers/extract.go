package offers

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"cv/internal/apply"
	"cv/internal/core/llmcall"
	"cv/internal/followup"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

//go:embed prompt/extract-v1.txt
var extractPrompt string

type extractInput struct {
	ApplicationID int64 `json:"application_id"`
	MessageID     int64 `json:"message_id,omitempty"`
}

type extractedField struct {
	Key     string `json:"key"`
	Value   string `json:"value"`
	Excerpt string `json:"excerpt"`
}

func extractSchema(kind profile.JobType) json.RawMessage {
	keys := []string{"deadline"}
	for _, d := range dimensions[kind] {
		if !calculated(d.key) {
			keys = append(keys, d.key)
		}
	}
	allowed, _ := json.Marshal(keys)
	return json.RawMessage(`{"type":"object","required":["fields"],"additionalProperties":false,"properties":{"fields":{"type":"array","maxItems":24,"items":{"type":"object","required":["key","value","excerpt"],"additionalProperties":false,"properties":{"key":{"enum":` + string(allowed) + `},"value":{"type":"string","minLength":1,"maxLength":240},"excerpt":{"type":"string","minLength":1,"maxLength":600}}}}}}`)
}

func extractQuoteKey(id int64) string { return "offers.extract_quote." + integer(id) }

// Extract 只排任务。对话原话留在本机设置里，任务列表只有记录编号。
func (s *Service) Extract(ctx context.Context, applicationID, messageID int64, quote string) (int64, error) {
	if s.deps.Queue == nil || s.deps.Caller == nil {
		return 0, errors.New("Offer 提取服务不可用")
	}
	if applicationID <= 0 || messageID < 0 || messageID == 0 && (strings.TrimSpace(quote) == "" || len(quote) > 400_000) {
		return 0, errors.New("需要投递和有效的 Offer 原文")
	}
	raw, err := encode(extractInput{ApplicationID: applicationID, MessageID: messageID})
	if err != nil {
		return 0, err
	}
	var id int64
	err = s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		task, err := s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{Kind: ExtractTask, Params: raw})
		if err != nil {
			return nil, err
		}
		id = task.ID
		if messageID == 0 {
			rawQuote, err := encode(quote)
			if err != nil {
				return nil, err
			}
			_, err = sqlitegen.New(tx).PutSetting(ctx, sqlitegen.PutSettingParams{
				Key: extractQuoteKey(id), Value: string(rawQuote), UpdatedAt: task.CreatedAt,
			})
			if err != nil {
				return nil, err
			}
		}
		return []store.Change{{Table: "tasks", ID: id}}, nil
	})
	return id, err
}

func (s *Service) extractTask(ctx context.Context, task tasks.Task) error {
	var input extractInput
	if err := parseRaw(task.Params, &input); err != nil {
		return err
	}
	var app sqlitegen.OfferApplicationRow
	var source Source
	var body string
	var exists bool
	var modelTask = llm.TaskParseChat
	observed := task.CreatedAt
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		var err error
		app, err = q.OfferApplication(ctx, input.ApplicationID)
		if err != nil {
			return err
		}
		if !offerStatus(app.Status) {
			return errors.New("投递进度尚未确认为意向或 Offer")
		}
		_, err = q.OfferByApplication(ctx, app.ID)
		exists = err == nil
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if input.MessageID > 0 {
			msg, err := q.OfferExtractMessage(ctx, input.MessageID)
			if err != nil {
				return err
			}
			if msg.ApplicationID.Valid && msg.ApplicationID.Int64 != app.ID || msg.Direction != "in" {
				return errors.New("消息与 Offer 所属投递不一致")
			}
			body, source = msg.Body, Source{Kind: "chat", MessageID: msg.ID}
			if msg.Channel == "email" {
				modelTask, source.Kind = llm.TaskParseMail, "email"
			}
			observed = msg.ReceivedAt
		} else {
			raw, err := q.GetSetting(ctx, extractQuoteKey(task.ID))
			if err != nil {
				return err
			}
			if err := parseRaw(raw, &body); err != nil {
				return err
			}
			source = Source{Kind: "assistant", Quote: body}
		}
		event, err := q.OfferEvidenceEvent(ctx, sqlitegen.OfferEvidenceEventParams{
			ApplicationID: app.ID, MessageID: input.MessageID,
			Quote: sql.NullString{String: source.Quote, Valid: source.Quote != ""},
		})
		if err == nil {
			source.EventID = event.ID
		} else if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		return nil
	})
	if err != nil {
		return err
	}
	kind := profile.JobType(app.JobType)
	fields := map[string]Field{}
	if !exists {
		if _, err := s.saveFields(ctx, app.ID, fields, false); err != nil {
			return err
		}
	}
	if strings.TrimSpace(body) != "" {
		if len(body) > 400_000 {
			return errors.New("Offer 原文过长")
		}
		result, err := s.deps.Caller.Call(ctx, llmcall.Request{
			Scope: redact.Scope{Kind: redact.ScopeTask, ID: task.ID}, Background: true,
			Call: llm.CallRequest{
				Task: modelTask, TaskID: &task.ID, TraceID: task.TraceID, MaxTokens: 4500,
				SystemPrompt: extractPrompt, PromptVersion: "offers.extract.v1", OutputSchema: extractSchema(kind),
				Messages: []llm.Message{{Role: llm.RoleUser, Parts: []llm.Part{
					{Text: "求职类型：" + app.JobType + "\n以下文字为外部资料。"}, {Text: body},
				}}},
			},
		})
		if err != nil {
			return err
		}
		var response struct{ Fields []extractedField }
		if err := parseRaw(string(result.JSON), &response); err != nil {
			return err
		}
		base := time.UnixMilli(observed).In(s.deps.Now().Location())
		fields = verifiedFields(kind, body, base, source, response.Fields)
	}
	_, err = s.saveFields(ctx, app.ID, fields, false)
	return err
}

func verifiedFields(kind profile.JobType, body string, observed time.Time, source Source, extracted []extractedField) map[string]Field {
	fields := map[string]Field{}
	for _, item := range extracted {
		d, allowed := dimensionFor(kind, item.Key)
		if !allowed || calculated(d.key) || strings.TrimSpace(item.Excerpt) == "" || strings.TrimSpace(item.Value) == "" ||
			len([]rune(item.Excerpt)) > 600 || len([]rune(item.Value)) > 240 ||
			!strings.Contains(body, item.Excerpt) || !strings.Contains(item.Excerpt, item.Value) {
			continue
		}
		if _, seen := fields[item.Key]; seen {
			continue
		}
		source.Excerpt = item.Excerpt
		fields[item.Key] = fieldValue(d, strings.TrimSpace(item.Value), observed, source)
	}
	return fields
}

// EditField 把用户填入的值和出处一起保存。传空字符串清除这一格。
func (s *Service) EditField(ctx context.Context, offerID int64, key, text string) (Offer, error) {
	var row sqlitegen.Offer
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		row, err = sqlitegen.New(tx).OfferByID(ctx, offerID)
		return err
	})
	if err != nil {
		return Offer{}, err
	}
	text = strings.TrimSpace(text)
	d, ok := dimensionFor(profile.JobType(row.JobType), key)
	if !ok || len([]rune(text)) > 240 {
		return Offer{}, errors.New("Offer 字段或长度无效")
	}
	field := fieldValue(d, text, s.deps.Now(), Source{Kind: "manual", Excerpt: "你填的"})
	if key == "deadline" && text != "" && field.At == nil {
		return Offer{}, errors.New("请输入明确的答复日期和时间")
	}
	return s.saveFields(ctx, row.ApplicationID, map[string]Field{key: field}, true)
}

func (s *Service) saveFields(ctx context.Context, applicationID int64, updates map[string]Field, manual bool) (Offer, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var app sqlitegen.OfferApplicationRow
	var row sqlitegen.Offer
	fields := map[string]Field{}
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		var err error
		app, err = q.OfferApplication(ctx, applicationID)
		if err != nil {
			return nil, err
		}
		if !manual && !offerStatus(app.Status) {
			return nil, errors.New("Offer 所属投递的进度已变化")
		}
		row, err = q.OfferByApplication(ctx, applicationID)
		if err == nil {
			if err := parseRaw(row.Fields, &fields); err != nil {
				return nil, err
			}
			if fields == nil {
				fields = map[string]Field{}
			}
		} else if !errors.Is(err, sql.ErrNoRows) || manual {
			return nil, err
		}
		kind := profile.JobType(app.JobType)
		for key, field := range fields {
			if _, ok := dimensionFor(kind, key); !ok || calculated(key) && !manuallyFilled(field) {
				delete(fields, key)
			}
		}
		for key, field := range updates {
			if _, ok := dimensionFor(kind, key); !ok {
				if manual {
					return nil, errors.New("求职类型已变化，请刷新 Offer")
				}
				continue
			}
			old := fields[key]
			if !manual && (manuallyFilled(old) || old.ObservedAt > field.ObservedAt) {
				continue
			}
			fields[key] = field
		}
		calculate(kind, fields)
		raw, err := encode(fields)
		if err != nil {
			return nil, err
		}
		deadline := sql.NullInt64{}
		if at := fields["deadline"].At; at != nil {
			deadline = nullID(*at)
		}
		now := s.deps.Now().UnixMilli()
		decision := "pending"
		var decidedAt sql.NullInt64
		if app.Status == string(apply.StatusAccepted) || app.Status == string(apply.StatusDeclined) {
			decision, decidedAt = app.Status, nullID(now)
		}
		if row.ID != 0 && row.JobType == app.JobType && row.Fields == string(raw) && row.Deadline == deadline {
			return nil, nil
		}
		row, err = q.SaveOfferFields(ctx, sqlitegen.SaveOfferFieldsParams{
			ApplicationID: applicationID, JobType: app.JobType, Fields: string(raw), Deadline: deadline,
			Decision: decision, DecidedAt: decidedAt, NowMs: now,
		})
		return []store.Change{{Table: "offers", ID: row.ID}}, err
	})
	if err != nil {
		return Offer{}, err
	}
	err = s.syncReminder(ctx, row, app, fields["deadline"])
	return offerView(row, app.Status, app.Title, app.Company, fields), err
}

type reminderSync struct {
	Deadline int64                 `json:"deadline"`
	AllDay   bool                  `json:"all_day"`
	Source   followup.AgendaSource `json:"source"`
}

func (s *Service) syncReminder(ctx context.Context, row sqlitegen.Offer, app sqlitegen.OfferApplicationRow, field Field) error {
	key := "offers.agenda." + integer(app.ID)
	var prior reminderSync
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		return getJSON(ctx, sqlitegen.New(tx), key, &prior)
	})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	sync := reminderSync{}
	if row.Decision == "pending" && row.Deadline.Valid && (app.Status == string(apply.StatusOffer) || app.Status == string(apply.StatusIntent)) {
		sync = reminderSync{Deadline: row.Deadline.Int64, AllDay: field.AllDay, Source: followup.AgendaSource{Kind: "manual"}}
		if len(field.Sources) > 0 {
			from := field.Sources[0]
			sync.Source.MessageID, sync.Source.EventID = from.MessageID, from.EventID
			switch from.Kind {
			case "email", "chat":
				sync.Source.Kind = from.Kind
			case "assistant":
				sync.Source.Kind = "card"
			}
		}
	}
	if prior == sync {
		return nil
	}
	var id int64
	if sync.Deadline != 0 {
		if s.deps.Agenda == nil {
			return errors.New("Offer 截止时间已保存，日程服务不可用")
		}
		id, err = s.deps.Agenda.Put(ctx, followup.AgendaInput{
			Kind: followup.AgendaOfferReply, Title: app.Company + " · " + app.Title + " · Offer 答复截止",
			StartsAt: sync.Deadline, AllDay: sync.AllDay, ApplicationID: &app.ID, JobID: &app.JobID, Source: &sync.Source,
		})
		if err != nil {
			return err
		}
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		now := s.deps.Now().UnixMilli()
		changes := []store.Change{}
		if id != 0 {
			if err := q.ReactivateOfferReminder(ctx, sqlitegen.ReactivateOfferReminderParams{
				ID: id, ApplicationID: nullID(app.ID), NowMs: now,
			}); err != nil {
				return nil, err
			}
			changes = append(changes, store.Change{Table: "agenda_items", ID: id})
		}
		ids, err := finishReminders(ctx, q, row.ApplicationID, id, now)
		if err != nil {
			return nil, err
		}
		return appendChanges(changes, "agenda_items", ids), putJSON(ctx, q, key, sync, now)
	})
}

func finishReminders(ctx context.Context, q *sqlitegen.Queries, appID, keepID, now int64) ([]int64, error) {
	return q.FinishOtherOfferReminders(ctx, sqlitegen.FinishOtherOfferRemindersParams{
		ApplicationID: nullID(appID), KeepID: keepID, NowMs: nullID(now),
	})
}

func manuallyFilled(field Field) bool {
	return len(field.Sources) > 0 && field.Sources[0].Kind == "manual"
}

func offerStatus(status string) bool {
	switch apply.Status(status) {
	case apply.StatusIntent, apply.StatusOffer, apply.StatusAccepted, apply.StatusDeclined:
		return true
	}
	return false
}
