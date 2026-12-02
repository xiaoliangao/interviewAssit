package progress

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strconv"
	"strings"
	"time"

	"cv/internal/applications"
	"cv/internal/apply"
	"cv/internal/core/proposals"
	"cv/internal/followup"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

func (s *Service) CardHandlers() map[string]proposals.Handler {
	return map[string]proposals.Handler{
		CardSignal: {DefaultTTL: 7 * 24 * time.Hour, Check: s.checkSignal, Execute: s.confirmSignal},
		CardStale:  {DefaultTTL: 7 * 24 * time.Hour, Execute: s.confirmStale},
	}
}

type storedItems struct {
	Items []proposals.Item `json:"items"`
}

func decodeSignalCard(row sqlitegen.Proposal) (SignalCard, error) {
	var entries storedItems
	var card SignalCard
	if row.Kind != CardSignal || row.Status != "pending" ||
		json.Unmarshal([]byte(row.Items), &entries) != nil || len(entries.Items) != 1 ||
		json.Unmarshal(entries.Items[0].Payload, &card) != nil {
		return card, errors.New("来源卡片已经处理或无法读取")
	}
	return card, nil
}

func (s *Service) checkSignal(_ context.Context, _ *sql.Tx, item proposals.Item) error {
	_, err := signalApproval(item)
	return err
}

func signalApproval(item proposals.Item) (SignalCard, error) {
	var card, submitted SignalCard
	if item.ProposalID <= 0 || json.Unmarshal(item.OriginalPayload, &card) != nil ||
		json.Unmarshal(item.Payload, &submitted) != nil || submitted.ApplicationID < 0 ||
		(card.ApplicationID > 0 && submitted.ApplicationID != card.ApplicationID) {
		return SignalCard{}, errors.New("来源卡片或投递归属无效")
	}
	appID, edits := submitted.ApplicationID, submitted.Edits
	submitted.ApplicationID, submitted.Edits = card.ApplicationID, nil
	if !reflect.DeepEqual(card, submitted) {
		return SignalCard{}, errors.New("请只修改投递归属和可编辑的面试安排")
	}
	if appID == 0 {
		return SignalCard{}, errors.New("请选择归属投递")
	}
	card.ApplicationID = appID
	if err := applySignalEdits(&card, edits); err != nil {
		return SignalCard{}, err
	}
	return card, nil
}

func applySignalEdits(card *SignalCard, edit *SignalEdits) error {
	if edit == nil {
		return nil
	}
	if card.Kind != interview && card.Kind != assessment {
		return errors.New("此进度没有可编辑的面试安排")
	}
	if edit.Round != nil {
		card.Round = strings.TrimSpace(*edit.Round)
	}
	if edit.Format != nil {
		card.Format = strings.TrimSpace(*edit.Format)
	}
	if edit.StartsAt != nil {
		card.StartsAt = *edit.StartsAt
	}
	if edit.EndsAt != nil {
		card.EndsAt = *edit.EndsAt
	}
	if edit.AddToAgenda != nil {
		card.AddToAgenda = *edit.AddToAgenda
	}
	if edit.RemindBeforeS != nil {
		card.RemindBeforeS = *edit.RemindBeforeS
	}
	if card.StartsAt < 0 || card.EndsAt < 0 || (card.EndsAt > 0 && (card.StartsAt == 0 || card.EndsAt <= card.StartsAt)) ||
		card.RemindBeforeS < 0 || card.RemindBeforeS > maxReminderSeconds ||
		len([]rune(card.Round)) > 100 || len([]rune(card.Format)) > 100 {
		return errors.New("面试安排或提醒时间无效")
	}
	return nil
}

type BackfillInput struct {
	Company  string `json:"company"`
	Role     string `json:"role"`
	TargetID int64  `json:"target_id,omitempty"`
	JD       string `json:"jd,omitempty"`
}

func (s *Service) AddForCard(ctx context.Context, proposalID int64, in BackfillInput) (apply.Application, error) {
	if s.deps.Apps == nil || proposalID <= 0 {
		return apply.Application{}, errors.New("投递补录尚未接入")
	}
	in.Company, in.Role = strings.TrimSpace(in.Company), strings.TrimSpace(in.Role)
	if in.Company == "" || in.Role == "" {
		return apply.Application{}, errors.New("请输入公司和岗位")
	}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		row, err := sqlitegen.New(tx).ProposalByID(ctx, proposalID)
		if err != nil {
			return err
		}
		card, err := decodeSignalCard(row)
		if err == nil && card.ApplicationID != 0 {
			err = errors.New("这张卡片已找到归属投递")
		}
		return err
	})
	if err != nil {
		return apply.Application{}, err
	}
	jd := strings.TrimSpace(in.JD)
	if jd == "" {
		jd = fmt.Sprintf("公司 %s\n岗位 %s", in.Company, in.Role)
	}
	out, err := s.deps.Apps.Add(ctx, applications.AddInput{
		Company: in.Company, Title: in.Role, TargetID: in.TargetID, JD: jd,
		Duplicate: "new", RequestKey: keyFor("progress.backfill:", proposalID), DeferResume: true,
	})
	if err != nil {
		return apply.Application{}, err
	}
	if out.Application == nil {
		return apply.Application{}, errors.New("补录投递仍需完善资料")
	}
	app := *out.Application
	err = s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		return nil, store.WriteSetting(ctx, sqlitegen.New(tx), keyFor("progress.backfill.", proposalID), app.ID, s.deps.Now().UnixMilli())
	})
	return app, err
}

func (s *Service) confirmSignal(ctx context.Context, tx *sql.Tx, item proposals.Item) (proposals.Execution, error) {
	q := sqlitegen.New(tx)
	card, err := signalApproval(item)
	proposalID := item.ProposalID
	if err != nil {
		return proposals.Execution{}, err
	}
	if s.deps.Apps == nil {
		return proposals.Execution{}, errors.New("投递服务未接入")
	}
	detail, err := q.ApplicationDetail(ctx, card.ApplicationID)
	if err != nil {
		return proposals.Execution{}, err
	}
	app := detail.Application
	for _, candidate := range card.Candidates {
		if candidate.ApplicationID == app.ID && candidate.UpdatedAt != app.UpdatedAt {
			return proposals.Execution{Message: "投递已更新，请打开投递详情核对进度"}, nil
		}
	}
	var backfillID int64
	if err := store.ReadSetting(ctx, q, keyFor("progress.backfill.", proposalID), &backfillID); err != nil {
		return proposals.Execution{}, err
	}
	steps := stepsFor(app, card.Signal, backfillID)
	if s.needsManual(Candidate{ApplicationID: app.ID, Status: apply.Status(app.Status), Channel: app.Channel}, steps) {
		return proposals.Execution{Message: "请打开投递详情手动更正状态"}, nil
	}

	basis := apply.BasisAssistant
	messageID := card.Source.MessageID
	switch card.Source.Kind {
	case "email":
		basis = apply.BasisEmail
	case "chat":
		basis = apply.BasisChat
	}
	now := s.deps.Now().UnixMilli()
	var changes []store.Change
	var eventID int64
	for _, next := range steps {
		updates, err := s.deps.Apps.TransitionTx(ctx, tx, app.ID, next, basis, card.Quote, messageID)
		if err != nil {
			return proposals.Execution{}, err
		}
		for _, update := range updates {
			if update.Table == "app_events" {
				eventID = update.ID
			}
		}
		changes = append(changes, updates...)
	}
	if eventID == 0 {
		eventID, err = q.ProgressAppendEvent(ctx, sqlitegen.ProgressAppendEventParams{
			ApplicationID: app.ID, FromStatus: store.NullString(app.Status), ToStatus: app.Status,
			Basis: string(basis), MessageID: store.NullID(messageID), Quote: store.NullString(card.Quote), NowMs: now,
		})
		if err != nil {
			return proposals.Execution{}, err
		}
		changes = append(changes, store.Change{Table: "app_events", ID: eventID})
	}
	if messageID > 0 {
		err := q.ProgressAttachMessage(ctx, sqlitegen.ProgressAttachMessageParams{ID: messageID, ApplicationID: store.Int64Value(app.ID)})
		if err != nil {
			return proposals.Execution{}, err
		}
		changes = append(changes, store.Change{Table: "messages", ID: messageID})
	}
	if card.Kind == interview || card.Kind == assessment {
		sourceKind := card.Source.Kind
		if sourceKind == "conversation" {
			sourceKind = "card"
		}
		_, updates, err := s.saveMeeting(ctx, q, meetingInput{
			row: app, company: detail.Company, signal: card.Signal, addAgenda: card.AddToAgenda, reminderSeconds: card.RemindBeforeS,
			source: followup.AgendaSource{Kind: sourceKind, MessageID: messageID, EventID: eventID, ProposalID: proposalID},
		}, now)
		if err != nil {
			return proposals.Execution{}, err
		}
		changes = append(changes, updates...)
	}
	var effect effectParams
	switch {
	case card.Kind == interview && s.deps.Library != nil:
		effect = effectParams{Kind: "library", ApplicationID: app.ID}
	case (card.Kind == offer || card.Kind == intent) && s.deps.Offers != nil:
		effect = effectParams{Kind: "offer", ApplicationID: app.ID, MessageID: messageID, EventID: eventID}
	}
	if effect.Kind != "" {
		taskChange, err := s.enqueueEffect(ctx, tx, effect, eventID)
		if err != nil {
			return proposals.Execution{}, err
		}
		changes = append(changes, taskChange)
	}
	return proposals.Execution{Message: "已记录投递进度", Changes: changes}, nil
}

func stepsFor(app sqlitegen.Application, signal Signal, backfillID int64) []apply.Status {
	status := apply.Status(app.Status)
	if backfillID == app.ID && status == apply.StatusDraft {
		return append([]apply.Status{apply.StatusApplied}, statusSteps(apply.StatusApplied, signal)...)
	}
	return statusSteps(status, signal)
}

type meetingInput struct {
	row             sqlitegen.Application
	company         string
	signal          Signal
	note            string
	addAgenda       bool
	reminderSeconds int64
	source          followup.AgendaSource
}

func meetingTime(signal Signal) (int64, *int64) {
	start := signal.StartsAt
	if start == 0 {
		if signal.Kind == assessment {
			return signal.Deadline, nil
		}
		return 0, nil
	}
	end := signal.EndsAt
	if end == 0 {
		end = start + time.Hour.Milliseconds()
		if signal.Kind == assessment && signal.Deadline > start {
			// 截止指可答题的最后时刻，护盾只覆盖填写的起止或默认时长。
			end = min(end, signal.Deadline)
		}
	}
	return start, &end
}

func durationSeconds(start int64, end *int64) sql.NullInt64 {
	if end == nil {
		return sql.NullInt64{}
	}
	return store.Int64Value((*end - start + 999) / 1000)
}

func (s *Service) saveMeeting(ctx context.Context, q *sqlitegen.Queries, input meetingInput, now int64) (int64, []store.Change, error) {
	start, end := meetingTime(input.signal)
	kind, agendaKind, label := "real", followup.AgendaInterview, "面试"
	if input.signal.Kind == assessment {
		kind, agendaKind, label = "assessment", followup.AgendaAssessment, "笔试或测评"
	}
	meta, err := json.Marshal(struct {
		Format   string `json:"format,omitempty"`
		Place    string `json:"place,omitempty"`
		URL      string `json:"url,omitempty"`
		LinkNote string `json:"link_note,omitempty"`
		Deadline int64  `json:"deadline,omitempty"`
		Note     string `json:"note,omitempty"`
	}{input.signal.Format, input.signal.Place, input.signal.URL, input.signal.LinkNote, input.signal.Deadline, input.note})
	if err != nil {
		return 0, nil, err
	}
	id, err := q.ProgressInsertInterview(ctx, sqlitegen.ProgressInsertInterviewParams{
		ApplicationID: store.Int64Value(input.row.ID), Kind: kind, Round: store.NullString(input.signal.Round),
		ScheduledAt: store.NullID(input.signal.StartsAt), DurationS: durationSeconds(start, end), Meta: store.NullString(string(meta)), NowMs: now,
	})
	if err != nil {
		return 0, nil, err
	}
	changes := []store.Change{{Table: "interviews", ID: id}}
	if !input.addAgenda || start == 0 {
		return id, changes, nil
	}
	if input.signal.Round != "" {
		label = input.signal.Round
	}
	before := time.Duration(input.reminderSeconds) * time.Second
	if before == 0 {
		before = -time.Second
	}
	row, err := s.putAgenda(ctx, q, followup.AgendaInput{
		Kind: agendaKind, Title: input.company + " · " + label, StartsAt: start, EndsAt: end,
		ApplicationID: &input.row.ID, JobID: &input.row.JobID, InterviewID: &id,
		Source: &input.source, RemindBefore: before,
	}, now)
	if err != nil {
		return 0, nil, err
	}
	return id, append(changes, store.Change{Table: "agenda_items", ID: row.ID}), nil
}

// ConfirmAssistantProgress 供 applications.Deps.ProgressConfirmed 接线，使用确认事务写入面试及日程。
func (s *Service) ConfirmAssistantProgress(ctx context.Context, tx *sql.Tx, card applications.ProgressCard, item proposals.Item, eventID int64) ([]store.Change, error) {
	var changes []store.Change
	var interviewID *int64
	q := sqlitegen.New(tx)
	if plan := card.Interview; plan != nil {
		detail, err := q.ApplicationDetail(ctx, card.ApplicationID)
		if err != nil {
			return nil, err
		}
		id, updates, err := s.saveMeeting(ctx, q, meetingInput{
			row: detail.Application, company: detail.Company, addAgenda: true, reminderSeconds: 3600, note: plan.Note,
			signal: Signal{Kind: interview, StartsAt: plan.At, Round: plan.Round, Place: plan.Place},
			source: followup.AgendaSource{Kind: "card", EventID: eventID, ProposalID: item.ProposalID},
		}, s.deps.Now().UnixMilli())
		if err != nil {
			return nil, err
		}
		interviewID, changes = &id, updates
	}
	if card.Brief != nil && *card.Brief {
		if s.deps.Prep == nil {
			return nil, errors.New("备面简报尚未接入")
		}
		change, err := s.enqueueEffect(ctx, tx, effectParams{Kind: "brief", ApplicationID: card.ApplicationID, InterviewID: interviewID}, eventID)
		if err != nil {
			return nil, err
		}
		changes = append(changes, change)
	}
	return changes, nil
}

type effectParams struct {
	Kind          string `json:"kind"`
	ApplicationID int64  `json:"application_id"`
	MessageID     int64  `json:"message_id,omitempty"`
	EventID       int64  `json:"event_id,omitempty"`
	InterviewID   *int64 `json:"interview_id,omitempty"`
}

func (s *Service) enqueueEffect(ctx context.Context, tx *sql.Tx, params effectParams, eventID int64) (store.Change, error) {
	if s.deps.Queue == nil {
		return store.Change{}, errors.New("进度后续任务尚未接入")
	}
	raw, err := json.Marshal(params)
	if err != nil {
		return store.Change{}, err
	}
	task, err := s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{
		Kind: EffectsTask, Params: raw, IdempotencyKey: keyFor(EffectsTask+":"+params.Kind+":", eventID),
	})
	return store.Change{Table: "tasks", ID: task.ID}, err
}

func (s *Service) runEffect(ctx context.Context, task tasks.Task) error {
	var in effectParams
	if json.Unmarshal([]byte(task.Params), &in) != nil {
		return errors.New("进度后续任务参数无效")
	}
	switch in.Kind {
	case "library":
		if s.deps.Library != nil {
			_, err := s.deps.Library.Refresh(ctx, in.ApplicationID)
			return err
		}
	case "offer":
		if s.deps.Offers != nil {
			var event sqlitegen.AppEvent
			err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
				var err error
				event, err = sqlitegen.New(tx).ProgressEvent(ctx, in.EventID)
				return err
			})
			if err != nil {
				return err
			}
			_, err = s.deps.Offers.Extract(ctx, in.ApplicationID, in.MessageID, event.Quote.String)
			return err
		}
	case "brief":
		if s.deps.Prep != nil {
			_, err := s.deps.Prep.EnqueueBrief(ctx, in.ApplicationID, in.InterviewID)
			return err
		}
	}
	return errors.New("进度后续任务尚未接入")
}

type StaleCard struct {
	ApplicationID int64        `json:"application_id"`
	AppliedAt     int64        `json:"applied_at"`
	FromStatus    apply.Status `json:"from_status"`
	ToStatus      apply.Status `json:"to_status"`
}

func (s *Service) staleCutoff() sql.NullInt64 {
	return store.Int64Value(s.deps.Now().AddDate(0, 0, -30).UnixMilli())
}

func (s *Service) RunStale(ctx context.Context, taskID int64) error {
	if s.deps.Proposals == nil || taskID <= 0 {
		return errors.New("投递提醒需要任务编号及卡片服务")
	}
	var rows []sqlitegen.ProgressStaleRow
	if err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		rows, err = sqlitegen.New(tx).ProgressStale(ctx, s.staleCutoff())
		return err
	}); err != nil {
		return err
	}
	for _, row := range rows {
		key := fmt.Sprintf("%s:%d:%d", CardStale, row.ID, row.AppliedAt.Int64)
		err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
			_, err := sqlitegen.New(tx).ProgressProposalByKey(ctx, sqlitegen.ProgressProposalByKeyParams{Kind: CardStale, DedupeKey: key})
			return err
		})
		if err == nil {
			continue
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		raw, err := json.Marshal(StaleCard{row.ID, row.AppliedAt.Int64, apply.StatusApplied, apply.StatusClosed})
		if err != nil {
			return err
		}
		_, err = s.deps.Proposals.Create(ctx, proposals.Draft{
			Kind: CardStale, Title: row.Company + " · " + row.Title + "已投递 30 天未回复",
			Source: proposals.FromTask, SourceID: taskID, DedupeKey: key,
			Items: []proposals.DraftItem{{
				Summary: "标记为已结束", Payload: raw, Target: keyFor("applications/", row.ID), TargetUpdatedAt: row.UpdatedAt,
			}},
		})
		if err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) confirmStale(ctx context.Context, tx *sql.Tx, item proposals.Item) (proposals.Execution, error) {
	var card StaleCard
	if json.Unmarshal(item.Payload, &card) != nil || item.Target != "applications/"+strconv.FormatInt(card.ApplicationID, 10) || s.deps.Apps == nil {
		return proposals.Execution{}, errors.New("投递提醒条目无效")
	}
	rows, err := sqlitegen.New(tx).ProgressStale(ctx, s.staleCutoff())
	if err != nil {
		return proposals.Execution{}, err
	}
	for _, row := range rows {
		if row.ID == card.ApplicationID && row.AppliedAt.Int64 == card.AppliedAt {
			changes, err := s.deps.Apps.TransitionTx(ctx, tx, row.ID, apply.StatusClosed, apply.BasisManual, "确认结束 30 天未回复的投递", 0)
			return proposals.Execution{Message: "已结束投递", Changes: changes}, err
		}
	}
	return proposals.Execution{Message: "这条投递已有新进展"}, nil
}
