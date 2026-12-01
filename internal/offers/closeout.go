package offers

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"

	"cv/internal/apply"
	"cv/internal/core/llmcall"
	"cv/internal/core/proposals"
	"cv/internal/followup"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const (
	acceptOffer     = "accept"
	stopActivity    = "stop"
	acceptReply     = "accept_reply"
	declineOffer    = "decline"
	cancelInterview = "cancel_interview"
	copyReply       = "copy"
	chatReply       = "boss"
	openMessage     = "open_message"
)

const bossChatURL = "https://www.zhipin.com/web/geek/chat"

var errCloseoutStale = errors.New("收尾对象已变化，请重新生成卡片")
var errCloseoutWrite = errors.New("收尾记录待补写")

type CloseoutItem struct {
	PlanID        int64    `json:"plan_id"`
	Index         int      `json:"index"`
	Kind          string   `json:"kind"`
	TargetID      int64    `json:"target_id"`
	ApplicationID int64    `json:"application_id,omitempty"`
	OfferID       int64    `json:"offer_id,omitempty"`
	InterviewID   int64    `json:"interview_id,omitempty"`
	Version       int64    `json:"version,omitempty"`
	AppVersion    int64    `json:"application_version,omitempty"`
	Stopper       string   `json:"stopper,omitempty"`
	Pending       []string `json:"pending,omitempty"`
	Delivery      string   `json:"delivery,omitempty"`
	Text          string   `json:"text,omitempty"`
	MessageID     int64    `json:"message_id,omitempty"`
	ThreadKey     string   `json:"thread_key,omitempty"`
}

type closeoutPlan struct {
	OfferID int64 `json:"offer_id"`
}

type CloseoutItemResult struct {
	Index    int    `json:"index"`
	Status   string `json:"status"`
	Text     string `json:"text,omitempty"`
	TaskID   int64  `json:"task_id,omitempty"`
	ActionID int64  `json:"action_id,omitempty"`
}

type CloseoutResult struct {
	CardID int64                `json:"card_id"`
	Items  []CloseoutItemResult `json:"items"`
}

func pickKey(id int64) string      { return "offers.closeout_pick." + integer(id) }
func cardKey(id int64) string      { return "offers.closeout_card." + integer(id) }
func closeTaskKey(id int64) string { return "offers.closeout_task." + integer(id) }
func resultKey(id int64, index int) string {
	return "offers.closeout_result." + integer(id) + "." + integer(int64(index))
}

func putJSON(ctx context.Context, q *sqlitegen.Queries, key string, val any, now int64) error {
	raw, err := encode(val)
	if err != nil {
		return err
	}
	_, err = q.PutSetting(ctx, sqlitegen.PutSettingParams{Key: key, Value: string(raw), UpdatedAt: now})
	return err
}

func getJSON[T any](ctx context.Context, q *sqlitegen.Queries, key string, val *T) error {
	raw, err := q.GetSetting(ctx, key)
	if err != nil {
		return err
	}
	return parseRaw(raw, val)
}

// PrepareCloseout 排起草任务，返回任务编号。《确认接受》在卡片同意后才改变状态。
func (s *Service) PrepareCloseout(ctx context.Context, offerID int64) (int64, error) {
	if offerID <= 0 || s.deps.Queue == nil || s.deps.Proposals == nil || s.deps.Apps == nil {
		return 0, errors.New("需要可用的 Offer 和收尾服务")
	}
	raw, err := encode(closeoutPlan{OfferID: offerID})
	if err != nil {
		return 0, err
	}
	task, err := s.deps.Queue.Enqueue(ctx, tasks.Spec{Kind: PlanTask, Params: raw})
	return task.ID, err
}

// CloseoutCard 在起草任务完成后返回卡片编号。未完成时返回 0。
func (s *Service) CloseoutCard(ctx context.Context, planID int64) (int64, error) {
	var id int64
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		id, err = sqlitegen.New(tx).OfferCardForPlan(ctx, cardKey(planID))
		return err
	})
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	return id, err
}

func (s *Service) planCloseout(ctx context.Context, task tasks.Task) error {
	if id, err := s.CloseoutCard(ctx, task.ID); id != 0 || err != nil {
		return err
	}
	var input closeoutPlan
	if err := parseRaw(task.Params, &input); err != nil {
		return err
	}
	title, items, summaries, err := s.closeoutItems(ctx, task.ID, input.OfferID)
	if err != nil {
		return err
	}
	for i := range items {
		item := &items[i]
		item.PlanID, item.Index = task.ID, i
		if item.Delivery == chatReply && (s.deps.Boss == nil || s.deps.Outward == nil) {
			item.Delivery, item.ThreadKey = copyReply, ""
		}
		if item.Delivery == chatReply || item.Delivery == copyReply {
			item.Text, err = s.draftReply(ctx, task, item.Kind)
			if err != nil {
				return err
			}
		}
	}
	draft := proposals.Draft{Kind: CardClose, Title: title, Source: proposals.FromTask, SourceID: task.ID, DedupeKey: cardKey(task.ID)}
	for i, item := range items {
		raw, err := encode(item)
		if err != nil {
			return err
		}
		entry := proposals.DraftItem{Summary: summaries[i], Payload: raw, TargetUpdatedAt: item.Version}
		switch item.Kind {
		case acceptOffer, acceptReply, declineOffer:
			entry.Target = "offers/" + integer(item.OfferID)
		case cancelInterview:
			entry.Target = "interviews/" + integer(item.InterviewID)
		}
		draft.Items = append(draft.Items, entry)
	}
	_, err = s.deps.Proposals.Create(ctx, draft)
	return err
}

func (s *Service) closeoutItems(ctx context.Context, planID, offerID int64) (string, []CloseoutItem, []string, error) {
	var root sqlitegen.OfferApplicationRow
	var offer sqlitegen.Offer
	var items []CloseoutItem
	var summaries []string
	add := func(item CloseoutItem, summary string) {
		item.PlanID, item.TargetID = planID, root.TargetID
		items, summaries = append(items, item), append(summaries, summary)
	}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		var err error
		offer, err = q.OfferByID(ctx, offerID)
		if err != nil {
			return err
		}
		root, err = q.OfferApplication(ctx, offer.ApplicationID)
		if err != nil {
			return err
		}
		if root.Status != string(apply.StatusOffer) || offer.Decision != "pending" {
			return errors.New("当前 Offer 无法接受")
		}
		base := CloseoutItem{Kind: acceptOffer, ApplicationID: root.ID, OfferID: offer.ID,
			Version: offer.UpdatedAt, AppVersion: root.UpdatedAt}
		add(base, "确认接受 · "+root.Company+" · "+root.Title)
		base.Kind = acceptReply
		if err := setDelivery(ctx, q, &base); err != nil {
			return err
		}
		add(base, "回复接受 · "+root.Company+" · "+root.Title)
		other, err := q.OfferOtherPending(ctx, sqlitegen.OfferOtherPendingParams{TargetID: root.TargetID, OfferID: offer.ID})
		if err != nil {
			return err
		}
		for _, row := range other {
			item := CloseoutItem{Kind: declineOffer, ApplicationID: row.ApplicationID, OfferID: row.ID,
				Version: row.UpdatedAt, AppVersion: row.ApplicationUpdatedAt}
			if err := setDelivery(ctx, q, &item); err != nil {
				return err
			}
			add(item, "婉拒 · "+row.Company+" · "+row.Title)
		}
		interviews, err := q.OfferFutureInterviews(ctx, sqlitegen.OfferFutureInterviewsParams{
			TargetID: root.TargetID, AcceptedApplicationID: root.ID, NowMs: nullID(s.deps.Now().UnixMilli()),
		})
		if err != nil {
			return err
		}
		for _, row := range interviews {
			item := CloseoutItem{Kind: cancelInterview, ApplicationID: row.ApplicationID, InterviewID: row.ID,
				Version: row.UpdatedAt, AppVersion: row.ApplicationUpdatedAt}
			if err := setDelivery(ctx, q, &item); err != nil {
				return err
			}
			when := time.UnixMilli(row.ScheduledAt.Int64).In(s.deps.Now().Location()).Format("01-02 15:04")
			add(item, strings.Join([]string{"取消面试", row.Company, row.Title, row.Round.String + " " + when}, " · "))
		}
		return nil
	})
	if err != nil {
		return "", nil, nil, err
	}
	seen := map[string]bool{}
	for _, stopper := range s.deps.Stoppers {
		label := stopper.Label()
		if label == "" || seen[label] {
			return "", nil, nil, errors.New("收尾活动名称为空或重复")
		}
		seen[label] = true
		pending, err := stopper.Pending(ctx, root.TargetID)
		if err != nil {
			return "", nil, nil, err
		}
		if len(pending) != 0 {
			pending = slices.Clone(pending)
			slices.Sort(pending)
			add(CloseoutItem{Kind: stopActivity, Stopper: label, Pending: pending}, "停止 · "+label)
		}
	}
	return "接受 " + root.Company + " · " + root.Title, items, summaries, nil
}

func setDelivery(ctx context.Context, q *sqlitegen.Queries, item *CloseoutItem) error {
	rows, err := q.OfferRecipientMessage(ctx, nullID(item.ApplicationID))
	if err != nil {
		return err
	}
	var chatID int64
	var thread string
	var ambiguous bool
	for _, row := range rows {
		if row.Channel != "boss" || row.ThreadKey == "" || hasMessageFlag(row.Flags, followup.FlagGreetingReceipt) {
			continue
		}
		if chatID == 0 {
			chatID, thread = row.ID, row.ThreadKey
		} else if thread != row.ThreadKey {
			ambiguous = true
			break
		}
	}
	if chatID != 0 && !ambiguous {
		item.Delivery, item.MessageID, item.ThreadKey = chatReply, chatID, thread
		return nil
	}
	item.Delivery = copyReply
	for _, row := range rows {
		if row.Channel == "email" {
			item.MessageID = row.ID
			if hasMessageFlag(row.Flags, followup.FlagATS) || hasMessageFlag(row.Flags, followup.FlagNoReply) {
				item.Delivery = openMessage
			}
			break
		}
	}
	return nil
}

func hasMessageFlag(raw, flag string) bool {
	var flags []string
	return json.Unmarshal([]byte(raw), &flags) == nil && slices.Contains(flags, flag)
}

//go:embed prompt/closeout-v1.txt
var closeoutPrompt string

const replySchema = `{"type":"object","required":["text"],"additionalProperties":false,"properties":{"text":{"type":"string","minLength":1,"maxLength":200}}}`

func (s *Service) draftReply(ctx context.Context, task tasks.Task, kind string) (string, error) {
	var topic, fallback string
	switch kind {
	case acceptReply:
		topic, fallback = "接受对方的 Offer", "您好，感谢您和团队的认可。我确认接受这份 Offer，期待与大家合作。"
	case declineOffer:
		topic, fallback = "婉拒对方的 Offer 或意向", "您好，感谢您和团队的认可。经过慎重考虑，我决定婉拒这次机会。感谢您的时间和理解。"
	case cancelInterview:
		topic, fallback = "取消已约好的面试", "您好，感谢您的面试邀请。由于我的求职安排有变，想取消这次面试。给您带来的不便，敬请见谅。"
	}
	if s.deps.Caller == nil {
		return fallback, nil
	}
	result, err := s.deps.Caller.Call(ctx, llmcall.Request{
		Scope: redact.Scope{Kind: redact.ScopeTask, ID: task.ID}, Background: true,
		Call: llm.CallRequest{Task: llm.TaskGreeting, TaskID: &task.ID, TraceID: task.TraceID,
			SystemPrompt:  closeoutPrompt,
			PromptVersion: "offers.closeout.v1", OutputSchema: json.RawMessage(replySchema), MaxTokens: 400,
			Messages: []llm.Message{{Role: llm.RoleUser, Parts: []llm.Part{{Text: topic}}}},
		},
	})
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	var reply struct{ Text string }
	if err == nil && json.Unmarshal(result.JSON, &reply) == nil && validReply(strings.TrimSpace(reply.Text)) {
		return strings.TrimSpace(reply.Text), nil
	}
	return fallback, nil
}

func validReply(text string) bool {
	return text != "" && len([]rune(text)) <= 200 && redact.MaskForLog(text) == text &&
		!strings.ContainsAny(text, "⟦⟧<>") && !strings.ContainsFunc(text, func(r rune) bool {
		return unicode.IsDigit(r) || unicode.IsControl(r) && r != '\n'
	})
}

func (s *Service) CardHandlers() map[string]proposals.Handler {
	return map[string]proposals.Handler{CardClose: {DefaultTTL: 24 * time.Hour, Check: s.checkCloseoutItem, Execute: s.queueCloseoutItem}}
}

func (s *Service) checkCloseoutItem(_ context.Context, _ *sql.Tx, item proposals.Item) error {
	var edited CloseoutItem
	if err := parseRaw(string(item.Payload), &edited); err != nil {
		return err
	}
	var original CloseoutItem
	if err := parseRaw(string(item.OriginalPayload), &original); err != nil {
		return err
	}
	if (original.Delivery != copyReply && original.Delivery != chatReply) || !validReply(edited.Text) {
		return errors.New("只能修改该条目的回复文案")
	}
	original.Text = edited.Text
	before, err := encode(original)
	if err != nil {
		return err
	}
	after, err := encode(edited)
	if err != nil {
		return err
	}
	if string(before) != string(after) {
		return errors.New("收尾对象不能修改")
	}
	return nil
}

func (s *Service) queueCloseoutItem(ctx context.Context, tx *sql.Tx, item proposals.Item) (proposals.Execution, error) {
	var pick CloseoutItem
	if err := parseRaw(string(item.Payload), &pick); err != nil {
		return proposals.Execution{}, err
	}
	q := sqlitegen.New(tx)
	var selected []CloseoutItem
	err := getJSON(ctx, q, pickKey(pick.PlanID), &selected)
	if errors.Is(err, sql.ErrNoRows) {
		if pick.Kind != acceptOffer || pick.Index != 0 {
			return proposals.Execution{}, errors.New("请勾选确认接受")
		}
	} else if err != nil {
		return proposals.Execution{}, err
	}
	for _, other := range selected {
		if other.Index == pick.Index {
			return proposals.Execution{}, errors.New("收尾条目重复")
		}
	}
	changes := []store.Change{{Table: "settings"}}
	if len(selected) == 0 {
		raw, err := encode(pick.PlanID)
		if err != nil {
			return proposals.Execution{}, err
		}
		task, err := s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{Kind: CloseTask, Params: raw, IdempotencyKey: closeTaskKey(pick.PlanID)})
		if err != nil {
			return proposals.Execution{}, err
		}
		changes = append(changes, store.Change{Table: "tasks", ID: task.ID})
	}
	if err := putJSON(ctx, q, pickKey(pick.PlanID), append(selected, pick), s.deps.Now().UnixMilli()); err != nil {
		return proposals.Execution{}, err
	}
	return proposals.Execution{Message: "已确认，等待执行", Changes: changes}, nil
}

func (s *Service) CloseoutResult(ctx context.Context, planID int64) (CloseoutResult, error) {
	result := CloseoutResult{Items: []CloseoutItemResult{}}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		var err error
		result.CardID, err = q.OfferCardForPlan(ctx, cardKey(planID))
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		var selected []CloseoutItem
		if err := getJSON(ctx, q, pickKey(planID), &selected); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil
			}
			return err
		}
		for _, item := range selected {
			view := CloseoutItemResult{Index: item.Index, Status: "queued"}
			err := getJSON(ctx, q, resultKey(planID, item.Index), &view)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			if view.TaskID != 0 {
				if err := readChatStatus(ctx, q, result.CardID, &view); err != nil {
					return err
				}
			}
			result.Items = append(result.Items, view)
		}
		return nil
	})
	return result, err
}

func (s *Service) runCloseout(ctx context.Context, task tasks.Task) error {
	var planID int64
	if err := parseRaw(task.Params, &planID); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var selected []CloseoutItem
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		return getJSON(ctx, sqlitegen.New(tx), pickKey(planID), &selected)
	})
	if err != nil {
		return err
	}
	if len(selected) == 0 || selected[0].Kind != acceptOffer {
		return errors.New("收尾缺少接受确认")
	}
	accepted := true
	for _, item := range selected {
		var result CloseoutItemResult
		err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
			return getJSON(ctx, sqlitegen.New(tx), resultKey(planID, item.Index), &result)
		})
		if err == nil {
			if item.Kind == acceptOffer {
				accepted = result.Status == "done"
			}
			continue
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		result = CloseoutItemResult{Index: item.Index, Status: "done"}
		if !accepted {
			result.Status = "skipped"
		} else if err := s.applyCloseoutItem(ctx, item); err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if errors.Is(err, errCloseoutWrite) {
				return err
			}
			result.Status = "failed"
			if errors.Is(err, errCloseoutStale) {
				result.Status = "stale"
			}
			if s.deps.Log != nil {
				s.deps.Log.DebugContext(ctx, "Offer 收尾条目未执行", "plan_id", planID, "index", item.Index, "status", result.Status)
			}
		}
		if item.Kind == acceptOffer {
			accepted = result.Status == "done"
		}
		if err := s.saveCloseoutResult(ctx, item, result); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) applyCloseoutItem(ctx context.Context, item CloseoutItem) error {
	switch item.Kind {
	case acceptOffer:
		return s.decideOffer(ctx, item, apply.StatusAccepted)
	case declineOffer:
		return s.decideOffer(ctx, item, apply.StatusDeclined)
	case cancelInterview:
		return s.cancelInterview(ctx, item)
	case stopActivity:
		for _, stopper := range s.deps.Stoppers {
			if stopper.Label() != item.Stopper {
				continue
			}
			pending, err := stopper.Pending(ctx, item.TargetID)
			if err != nil || len(pending) == 0 {
				return err
			}
			pending = slices.Clone(pending)
			slices.Sort(pending)
			if !slices.Equal(item.Pending, pending) {
				return errCloseoutStale
			}
			return stopper.Stop(ctx, item.TargetID)
		}
		return errCloseoutStale
	case acceptReply:
		return nil
	default:
		return errors.New("未知收尾条目")
	}
}

func (s *Service) decideOffer(ctx context.Context, item CloseoutItem, status apply.Status) error {
	app, err := s.deps.Apps.Get(ctx, item.ApplicationID)
	if err != nil {
		return err
	}
	if app.TargetID != item.TargetID || (app.Status != status && app.UpdatedAt != item.AppVersion) {
		return errCloseoutStale
	}
	// 接受、婉拒走既有迁移和事件；后续重跑可补齐 Offer 决定。
	var offer sqlitegen.Offer
	if err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		offer, err = sqlitegen.New(tx).OfferByID(ctx, item.OfferID)
		return err
	}); err != nil {
		return err
	}
	if offer.ApplicationID != app.ID || (offer.Decision != string(status) && (offer.Decision != "pending" || offer.UpdatedAt != item.Version)) {
		return errCloseoutStale
	}
	if app.Status != status {
		word := "确认接受"
		if status == apply.StatusDeclined {
			word = "确认婉拒"
		}
		if err := s.deps.Apps.Transition(ctx, app.ID, status, apply.BasisManual, fmt.Sprintf("%s · Offer 收尾 #%d", word, item.PlanID)); err != nil {
			return err
		}
	}
	err = s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		now := s.deps.Now().UnixMilli()
		if err := q.SetOfferDecision(ctx, sqlitegen.SetOfferDecisionParams{Decision: string(status), NowMs: nullID(now), ID: item.OfferID}); err != nil {
			return nil, err
		}
		ids, err := finishReminders(ctx, q, app.ID, 0, now)
		return appendChanges([]store.Change{{Table: "offers", ID: item.OfferID}}, "agenda_items", ids), err
	})
	if err != nil {
		return errors.Join(errCloseoutWrite, err)
	}
	return nil
}

func (s *Service) cancelInterview(ctx context.Context, item CloseoutItem) error {
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		app, err := q.OfferApplication(ctx, item.ApplicationID)
		if err != nil {
			return nil, err
		}
		if app.TargetID != item.TargetID || app.Status == string(apply.StatusAccepted) {
			return nil, errCloseoutStale
		}
		interview, err := q.OfferInterview(ctx, item.InterviewID)
		if err != nil {
			return nil, err
		}
		if interview.ApplicationID != nullID(app.ID) {
			return nil, errCloseoutStale
		}
		var meta cancellation
		if interview.Meta.Valid && json.Unmarshal([]byte(interview.Meta.String), &meta) != nil {
			return nil, errors.New("面试记录格式无效")
		}
		if meta.CanceledAt != 0 {
			if meta.PlanID == item.PlanID {
				return nil, nil
			}
			return nil, errCloseoutStale
		}
		now := s.deps.Now().UnixMilli()
		count, err := q.CancelOfferInterview(ctx, sqlitegen.CancelOfferInterviewParams{ID: item.InterviewID, ExpectedVersion: item.Version, NowMs: now, PlanID: item.PlanID})
		if err != nil {
			return nil, err
		}
		if count != 1 {
			return nil, errCloseoutStale
		}
		ids, err := q.FinishOfferInterviewReminders(ctx, sqlitegen.FinishOfferInterviewRemindersParams{InterviewID: nullID(item.InterviewID), NowMs: nullID(now)})
		return appendChanges([]store.Change{{Table: "interviews", ID: item.InterviewID}}, "agenda_items", ids), err
	})
}

type cancellation struct {
	CanceledAt int64 `json:"canceled_at"`
	PlanID     int64 `json:"offer_closeout_plan_id"`
}
