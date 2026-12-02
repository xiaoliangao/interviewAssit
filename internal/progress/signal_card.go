package progress

import (
	"context"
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
	"cv/internal/store"
	"cv/internal/store/sqlitegen"

	"golang.org/x/net/publicsuffix"
)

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
		inThread := slices.Contains(thread, store.Int64Value(app.ID))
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
			if err := store.ReadSetting(ctx, q, keyFor("progress.backfill.", proposalID), &backfillID); err != nil {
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
