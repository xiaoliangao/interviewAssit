package progress

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"net/mail"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode"

	"cv/internal/apply"
	"cv/internal/core/proposals"
	"cv/internal/followup"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"

	"golang.org/x/net/publicsuffix"
)

type Candidate struct {
	ApplicationID int64        `json:"application_id"`
	JobID         int64        `json:"job_id"`
	Company       string       `json:"company"`
	Role          string       `json:"role"`
	Status        apply.Status `json:"status"`
	UpdatedAt     int64        `json:"updated_at"`
	Channel       string       `json:"-"`
}

type SignalSource struct {
	Kind           string `json:"kind"`
	MessageID      int64  `json:"message_id,omitempty"`
	ConversationID int64  `json:"conversation_id,omitempty"`
}

type SignalCard struct {
	Signal
	Source         SignalSource `json:"source"`
	Candidates     []Candidate  `json:"candidates"`
	ApplicationID  int64        `json:"application_id,omitempty"`
	FromStatus     apply.Status `json:"from_status,omitempty"`
	ToStatus       apply.Status `json:"to_status,omitempty"`
	RequiresManual bool         `json:"requires_manual"`
	ReplyAllowed   bool         `json:"reply_allowed"`
	ReplyHint      string       `json:"reply_hint,omitempty"`
	AddToAgenda    bool         `json:"add_to_agenda"`
	RemindBeforeS  int64        `json:"remind_before_s,omitempty"`
	AgendaEndsAt   *int64       `json:"agenda_ends_at,omitempty"`
	Conflicts      []Conflict   `json:"conflicts"`
	Edits          *SignalEdits `json:"edits,omitempty"`
}

type SignalEdits struct {
	Round         *string `json:"round,omitempty"`
	Format        *string `json:"format,omitempty"`
	StartsAt      *int64  `json:"starts_at,omitempty"`
	EndsAt        *int64  `json:"ends_at,omitempty"`
	AddToAgenda   *bool   `json:"add_to_agenda,omitempty"`
	RemindBeforeS *int64  `json:"remind_before_s,omitempty"`
}

type Conflict struct {
	ID       int64  `json:"id"`
	Title    string `json:"title"`
	StartsAt int64  `json:"starts_at"`
	EndsAt   *int64 `json:"ends_at,omitempty"`
}

func (s *Service) conflicts(ctx context.Context, q *sqlitegen.Queries, signal Signal) ([]Conflict, error) {
	found := []Conflict{}
	start, end := meetingTime(signal)
	if start == 0 || end == nil {
		return found, nil
	}
	rows, err := q.ProgressAgendaRange(ctx, sqlitegen.ProgressAgendaRangeParams{StartMs: start, EndMs: *end})
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		if !row.DoneAt.Valid && !boolInt(row.AllDay) && row.EndsAt.Valid {
			found = append(found, Conflict{row.ID, row.Title, row.StartsAt, intPtr(row.EndsAt)})
		}
	}
	return found, nil
}

func (s *Service) Ingest(ctx context.Context, messageID int64) error {
	row, err := s.message(ctx, messageID)
	if err != nil || row.SignalAt.Valid {
		return err
	}
	flags := messageFlags(row)
	if ignored(row, flags) || (row.Direction == "out" && !isResumeSent(row, flags)) {
		return s.finishSignal(ctx, row.ID, Signal{Kind: other}, nil, nil)
	}
	if s.deps.Queue == nil {
		return errors.New("进度识别尚未接入任务队列")
	}
	raw, err := json.Marshal(messageID)
	if err != nil {
		return err
	}
	task, err := s.deps.Queue.Enqueue(ctx, tasks.Spec{Kind: IngestTask, Params: raw, IdempotencyKey: keyFor(IngestTask+":", row.ID)})
	if err != nil || task.State != "waiting_user" {
		return err
	}
	err = s.deps.Queue.Resume(ctx, task.ID)
	if errors.Is(err, sql.ErrNoRows) {
		// 另一轮已经恢复了同一任务。
		return nil
	}
	return err
}

func (s *Service) message(ctx context.Context, id int64) (sqlitegen.Message, error) {
	var row sqlitegen.Message
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		row, err = sqlitegen.New(tx).ProgressMessage(ctx, id)
		return err
	})
	return row, err
}

func messageFlags(row sqlitegen.Message) map[string]bool {
	var flags []string
	_ = json.Unmarshal([]byte(row.Flags), &flags)
	out := make(map[string]bool, len(flags))
	for _, flag := range flags {
		out[flag] = true
	}
	return out
}

func isResumeSent(row sqlitegen.Message, flags map[string]bool) bool {
	if row.Direction != "out" || row.Channel != "boss" {
		return false
	}
	var routing struct {
		Kind string `json:"kind"`
	}
	_ = json.Unmarshal([]byte(row.Parsed.String), &routing)
	return flags["resume_sent"] || routing.Kind == "resume"
}

func ignored(row sqlitegen.Message, flags map[string]bool) bool {
	return flags[followup.FlagAutoReply] || flags[followup.FlagGreetingReceipt] ||
		(row.Direction == "in" && flags[followup.FlagPeerRead])
}

func (s *Service) runIngest(ctx context.Context, task tasks.Task) error {
	var id int64
	if json.Unmarshal([]byte(task.Params), &id) != nil || id <= 0 {
		return errors.New("来源消息编号无效")
	}
	row, err := s.message(ctx, id)
	if err != nil || row.SignalAt.Valid {
		return err
	}
	flags := messageFlags(row)
	if ignored(row, flags) {
		return s.finishSignal(ctx, id, Signal{Kind: other}, nil, nil)
	}
	source := SignalSource{Kind: "chat", MessageID: id}
	modelTask := llm.TaskParseChat
	if row.Channel == "email" {
		source.Kind, modelTask = "email", llm.TaskParseMail
	}
	quote := row.Body
	if strings.TrimSpace(quote) == "" {
		quote = row.Subject.String
	}
	var signal Signal
	switch {
	case row.Direction == "out":
		signal = Signal{Kind: other}
		if isResumeSent(row, flags) {
			signal = Signal{Kind: resumeSent, Quote: quote}
		}
	case flags[followup.FlagContactRequest]:
		signal = Signal{Kind: contactRequest, Quote: quote}
	case flags[followup.FlagResumeRequest] && strings.TrimSpace(quote) != "":
		signal = Signal{Kind: positive, PositiveKind: "resume", Quote: quote}
	case s.unrelated(ctx, row, task.ID):
		signal = Signal{Kind: other, Triage: "jev"}
	default:
		signal, err = s.parse(ctx, externalMessage{row.Subject.String, row.Body},
			time.UnixMilli(row.ReceivedAt).In(s.deps.Now().Location()), modelTask,
			redact.Scope{Kind: redact.ScopeTask, ID: task.ID}, &task.ID)
		if err != nil {
			return err
		}
	}
	var card SignalCard
	err = s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		card, err = s.signalCard(ctx, sqlitegen.New(tx), source, &row, signal)
		return err
	})
	if err != nil {
		return err
	}
	// 已明确是系统代发的消息只用于进度，真正的 HR 回复才发通知；邮件分拣判为无关的（广告、推送）不发。
	var notice *followup.Notice
	if signal.Triage == "" {
		notice = s.replyNotice(ctx, row, card)
	}
	if signal.Kind != other && signal.Kind != contactRequest && signal.Quote != "" {
		id, err := s.createSignal(ctx, card, proposals.FromTask, task.ID, keyFor(CardSignal+":message:", row.ID))
		if err != nil {
			return err
		}
		if notice != nil {
			notice.ProposalID = id
		}
	}
	return s.finishSignal(ctx, row.ID, signal, &card, notice)
}

func (s *Service) replyNotice(ctx context.Context, row sqlitegen.Message, card SignalCard) *followup.Notice {
	if s.deps.Notifier == nil || row.Direction != "in" {
		return nil
	}
	kind, title := "hr_reply", "收到招聘方的新回复"
	if card.Kind == contactRequest {
		kind, title = "contact_request", "招聘方希望交换联系方式"
	} else if !card.ReplyAllowed && row.Channel == "email" {
		return nil
	}
	body := []rune(strings.TrimSpace(row.Body))
	if len(body) == 0 {
		body = []rune(strings.TrimSpace(row.Subject.String))
	}
	if len(body) > 180 {
		body = append(body[:180], '…')
	}
	n := &followup.Notice{Kind: kind, Title: title, Body: string(body), ApplicationID: card.ApplicationID,
		Tailor: card.Kind == positive && card.PositiveKind == "resume"}
	if card.ApplicationID != 0 {
		for _, candidate := range card.Candidates {
			if candidate.ApplicationID == card.ApplicationID {
				n.JobID = candidate.JobID
				if s.deps.Jobs != nil {
					job, err := s.deps.Jobs.Get(ctx, n.JobID)
					if err == nil {
						if kind == "contact_request" {
							n.Title = job.Company + " · 招聘方希望交换联系方式"
						} else {
							n.Title = job.Company + " · " + job.Title + "有新回复"
						}
					}
				}
				break
			}
		}
	}
	if n.JobID == 0 || kind == contactRequest {
		n.Tailor = false
	}
	return n
}

func (s *Service) finishSignal(ctx context.Context, id int64, signal Signal, card *SignalCard, notice *followup.Notice) error {
	raw, err := json.Marshal(signal)
	if err != nil {
		return err
	}
	taken := false
	err = s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		row, err := q.ProgressMessage(ctx, id)
		if err != nil || row.SignalAt.Valid {
			return nil, err
		}
		if card != nil && card.ApplicationID > 0 && !row.ApplicationID.Valid {
			if err := q.ProgressAttachMessage(ctx, sqlitegen.ProgressAttachMessageParams{
				ID: id, ApplicationID: intValue(card.ApplicationID),
			}); err != nil {
				return nil, err
			}
		}
		now := s.deps.Now().UnixMilli()
		if err := q.ProgressMarkSignal(ctx, sqlitegen.ProgressMarkSignalParams{ID: id, NowMs: intValue(now), Parsed: string(raw)}); err != nil {
			return nil, err
		}
		if notice != nil {
			count, err := q.ProgressTakeNotice(ctx, sqlitegen.ProgressTakeNoticeParams{ID: id, NowMs: intValue(now)})
			if err != nil {
				return nil, err
			}
			taken = count == 1
		}
		return []store.Change{{Table: "messages", ID: id}}, nil
	})
	if err == nil && taken {
		s.deps.Notifier.Notify(context.WithoutCancel(ctx), *notice)
	}
	return err
}

func (s *Service) FromText(ctx context.Context, text string, conversationID int64) (int64, error) {
	if conversationID <= 0 {
		return 0, errors.New("截图文字需要关联对话")
	}
	if strings.TrimSpace(text) == "" {
		return 0, nil
	}
	source := SignalSource{Kind: "conversation", ConversationID: conversationID}
	signal, err := s.parse(ctx, externalMessage{Body: text}, s.deps.Now(), llm.TaskParseChat,
		redact.Scope{Kind: redact.ScopeConversation, ID: conversationID}, nil)
	if err != nil || signal.Kind == other || signal.Kind == contactRequest {
		return 0, err
	}
	var card SignalCard
	err = s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		card, err = s.signalCard(ctx, sqlitegen.New(tx), source, nil, signal)
		return err
	})
	if err != nil {
		return 0, err
	}
	return s.createSignal(ctx, card, proposals.FromConversation, conversationID, CardSignal+":conversation:"+rand.Text())
}

func (s *Service) signalCard(ctx context.Context, q *sqlitegen.Queries, source SignalSource, row *sqlitegen.Message, signal Signal) (SignalCard, error) {
	matches, err := matchCandidates(ctx, q, row, signal)
	if err != nil {
		return SignalCard{}, err
	}
	card := SignalCard{Signal: signal, Source: source, Candidates: matches,
		ReplyAllowed: row != nil && row.Direction == "in", Conflicts: []Conflict{}}
	if row != nil && row.Channel == "email" {
		flags := messageFlags(*row)
		addr := senderAddress(row.Sender.String)
		local, _, _ := strings.Cut(addr, "@")
		local = strings.NewReplacer("-", "", "_", "", ".", "").Replace(local)
		if flags[followup.FlagNoReply] || flags[followup.FlagATS] ||
			strings.HasPrefix(local, "noreply") || strings.HasPrefix(local, "donotreply") {
			card.ReplyAllowed = false
			card.ReplyHint = "请通过原邮件中的链接操作。"
		}
	}
	if len(matches) == 1 {
		candidate := matches[0]
		card.ApplicationID, card.FromStatus = candidate.ApplicationID, candidate.Status
		steps := statusSteps(candidate.Status, signal)
		if len(steps) > 0 {
			card.ToStatus = steps[len(steps)-1]
			card.RequiresManual = s.needsManual(candidate, steps)
		}
	}
	if signal.Kind == interview || signal.Kind == assessment {
		card.AddToAgenda = true
		card.RemindBeforeS = int64(time.Hour / time.Second)
		if signal.Kind == assessment && signal.StartsAt == 0 {
			card.RemindBeforeS = int64(24 * time.Hour / time.Second)
		}
		_, card.AgendaEndsAt = meetingTime(signal)
		card.Conflicts, err = s.conflicts(ctx, q, signal)
	}
	return card, err
}

func statusSteps(status apply.Status, signal Signal) []apply.Status {
	switch signal.Kind {
	case interview:
		if status == apply.StatusGreeted {
			return []apply.Status{apply.StatusApplied, apply.StatusInterviewing}
		}
		return []apply.Status{apply.StatusInterviewing}
	case assessment:
		return []apply.Status{apply.StatusAssessment}
	case rejection:
		if status == apply.StatusGreeted {
			return []apply.Status{apply.StatusClosed}
		}
		return []apply.Status{apply.StatusRejected}
	case intent:
		return []apply.Status{apply.StatusIntent}
	case offer:
		return []apply.Status{apply.StatusOffer}
	case positive, resumeSent:
		if status == apply.StatusGreeted {
			return []apply.Status{apply.StatusApplied}
		}
	}
	return nil
}

func (s *Service) needsManual(candidate Candidate, steps []apply.Status) bool {
	if len(steps) == 0 {
		return false
	}
	if s.deps.Apps == nil {
		return true
	}
	app := apply.Application{ID: candidate.ApplicationID, Status: candidate.Status, Channel: candidate.Channel}
	for _, to := range steps {
		if s.deps.Apps.CanTransition(app, to) != nil {
			return true
		}
		app.Status = to
	}
	return false
}

func matchCandidates(ctx context.Context, q *sqlitegen.Queries, row *sqlitegen.Message, signal Signal) ([]Candidate, error) {
	details, err := q.ProgressApplicationDetails(ctx)
	if err != nil {
		return nil, err
	}
	var thread []sql.NullInt64
	domain := ""
	if row != nil {
		if row.ApplicationID.Valid {
			thread = []sql.NullInt64{row.ApplicationID}
		} else if row.ThreadKey != "" {
			thread, err = q.ProgressThreadApps(ctx, sqlitegen.ProgressThreadAppsParams{
				Channel: row.Channel, ThreadKey: row.ThreadKey, AccountID: row.AccountID,
			})
			if err != nil {
				return nil, err
			}
		}
		if row.Channel == "email" && !messageFlags(*row)[followup.FlagATS] {
			_, domain, _ = strings.Cut(senderAddress(row.Sender.String), "@")
		}
	}
	result := []Candidate{}
	best := -1
	for _, detail := range details {
		app := detail.Application
		inThread := slices.Contains(thread, intValue(app.ID))
		if len(thread) != 0 && !inThread {
			continue
		}
		company := matchName(signal.Company, detail.Company, detail.Aliases)
		role := sameName(signal.Role, detail.Title)
		onDomain := (sameDomain(domain, detail.Url.String) || sameDomain(domain, detail.CareersUrl.String))
		if !inThread && !company && !role && !onDomain {
			continue
		}
		if !inThread && signal.Company != "" && !company && !onDomain {
			continue
		}
		score := 0
		if inThread {
			score += 8
		}
		if onDomain {
			score += 4
		}
		if company {
			score += 2
		}
		if role {
			score++
		} else if !inThread && signal.Role != "" {
			continue
		}
		if score > best {
			best = score
			result = result[:0]
		}
		if score == best {
			result = append(result, Candidate{
				ApplicationID: app.ID, JobID: app.JobID, Company: detail.Company,
				Role: detail.Title, Status: apply.Status(app.Status), UpdatedAt: app.UpdatedAt, Channel: app.Channel,
			})
		}
	}
	return result, nil
}

func sameName(a, b string) bool {
	key := func(text string) string {
		return strings.Map(func(r rune) rune {
			if unicode.IsSpace(r) {
				return -1
			}
			return unicode.ToLower(r)
		}, text)
	}
	return key(a) != "" && key(a) == key(b)
}

func matchName(name, canonical, aliases string) bool {
	if sameName(name, canonical) {
		return true
	}
	var values []string
	_ = json.Unmarshal([]byte(aliases), &values)
	return slices.ContainsFunc(values, func(alias string) bool { return sameName(name, alias) })
}

func senderAddress(raw string) string {
	if addr, err := mail.ParseAddress(raw); err == nil {
		return strings.ToLower(addr.Address)
	}
	return ""
}

func sameDomain(domain, rawURL string) bool {
	if domain == "" || !strings.Contains(domain, ".") {
		return false
	}
	switch domain {
	case "qq.com", "163.com", "126.com", "gmail.com", "outlook.com", "hotmail.com", "foxmail.com", "bosszhipin.com", "zhipin.com":
		return false
	}
	u, err := url.Parse(rawURL)
	if err != nil {
		return false
	}
	host := strings.TrimPrefix(strings.ToLower(u.Hostname()), "www.")
	if host == domain {
		return true
	}
	jobDomain, err := publicsuffix.EffectiveTLDPlusOne(host)
	if err != nil {
		return false
	}
	senderDomain, err := publicsuffix.EffectiveTLDPlusOne(domain)
	return err == nil && jobDomain == senderDomain
}

func signalTitle(kind string) string {
	switch kind {
	case interview:
		return "确认面试邀请"
	case assessment:
		return "确认笔试或测评"
	case rejection:
		return "确认拒信"
	case intent:
		return "确认录用意向"
	case offer:
		return "确认录用通知"
	case resumeSent:
		return "确认简历已发送"
	default:
		return "确认招聘方回复"
	}
}

func (s *Service) createSignal(ctx context.Context, card SignalCard, source proposals.Source, sourceID int64, key string) (int64, error) {
	if s.deps.Proposals == nil {
		return 0, errors.New("进度识别尚未接入卡片服务")
	}
	var oldID int64
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		oldID, err = sqlitegen.New(tx).ProgressProposalByKey(ctx, sqlitegen.ProgressProposalByKeyParams{Kind: CardSignal, DedupeKey: key})
		return err
	})
	if !errors.Is(err, sql.ErrNoRows) {
		return oldID, err
	}
	raw, err := json.Marshal(card)
	if err != nil {
		return 0, err
	}
	summary := "查阅原文并确认进度"
	if card.ApplicationID == 0 {
		summary = "请选择归属投递，也可以补建一条投递"
	}
	if card.RequiresManual {
		summary = "需要手动更正"
	}
	item := proposals.DraftItem{Summary: summary, Payload: raw}
	if card.ApplicationID > 0 {
		item.Target = keyFor("applications/", card.ApplicationID)
		item.TargetUpdatedAt = card.Candidates[0].UpdatedAt
	}
	return s.deps.Proposals.Create(ctx, proposals.Draft{
		Kind: CardSignal, Title: signalTitle(card.Kind), Source: source, SourceID: sourceID, DedupeKey: key,
		Items: []proposals.DraftItem{item},
	})
}

type MessageSource struct {
	ID         int64  `json:"id"`
	Channel    string `json:"channel"`
	Sender     string `json:"sender,omitempty"`
	Subject    string `json:"subject,omitempty"`
	Body       string `json:"body"`
	ReceivedAt int64  `json:"received_at"`
}

func (s *Service) GetMessage(ctx context.Context, id int64) (MessageSource, error) {
	row, err := s.message(ctx, id)
	if err != nil {
		return MessageSource{}, err
	}
	return MessageSource{row.ID, row.Channel, row.Sender.String, row.Subject.String, row.Body, row.ReceivedAt}, nil
}

// PreviewSignal 供界面在选择归属或修改面试时段时重算状态和冲突。
func (s *Service) PreviewSignal(ctx context.Context, proposalID, applicationID int64, edits *SignalEdits) (SignalCard, error) {
	var card SignalCard
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		row, err := q.ProposalByID(ctx, proposalID)
		if err != nil {
			return err
		}
		card, err = decodeSignalCard(row)
		if err != nil {
			return err
		}
		if card.ApplicationID > 0 {
			if applicationID > 0 && applicationID != card.ApplicationID {
				return errors.New("投递归属修改无效")
			}
			applicationID = card.ApplicationID
		}
		if applicationID > 0 {
			app, err := q.ApplicationGet(ctx, applicationID)
			if err != nil {
				return err
			}
			var backfillID int64
			if err := readSetting(ctx, q, keyFor("progress.backfill.", proposalID), &backfillID); err != nil {
				return err
			}
			card.ApplicationID, card.FromStatus, card.ToStatus = app.ID, apply.Status(app.Status), ""
			steps := stepsFor(app, card.Signal, backfillID)
			card.RequiresManual = s.needsManual(Candidate{Status: card.FromStatus, Channel: app.Channel}, steps)
			if len(steps) > 0 {
				card.ToStatus = steps[len(steps)-1]
			}
		}
		if err := applySignalEdits(&card, edits); err != nil {
			return err
		}
		if card.Kind == interview || card.Kind == assessment {
			_, card.AgendaEndsAt = meetingTime(card.Signal)
			card.Conflicts, err = s.conflicts(ctx, q, card.Signal)
		}
		return err
	})
	return card, err
}
