package intake

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type ChatItem struct {
	ExperienceID int64                  `json:"experience_id,omitempty"`
	Kind         profile.ExperienceKind `json:"kind,omitempty"`
	Title        string                 `json:"title,omitempty"`
	Org          string                 `json:"org,omitempty"`
	Period       string                 `json:"period,omitempty"`
	Label        string                 `json:"label"`
	Text         string                 `json:"text"`
	Quote        string                 `json:"quote"`
	Involvement  profile.Involvement    `json:"involvement,omitempty"`
}

// AppendChat 由助手在核对当前消息后调用，草稿与经历库各自独立保存。
func AppendChat(ctx context.Context, db *store.DB, at time.Time, conversationID int64, userText string, items []ChatItem) (int, error) {
	if conversationID <= 0 || len(items) == 0 {
		return 0, errors.New("建档需要当前对话和至少一条要点")
	}
	if len(items) > maxClaims {
		return 0, errClaims
	}
	for i := range items {
		item := &items[i]
		item.Title, item.Org, item.Period = strings.TrimSpace(item.Title), strings.TrimSpace(item.Org), strings.TrimSpace(item.Period)
		item.Label, item.Text, item.Quote = strings.TrimSpace(item.Label), strings.TrimSpace(item.Text), strings.TrimSpace(item.Quote)
		for _, field := range []string{item.Title, item.Org, item.Period, item.Label, item.Text, item.Quote} {
			if HasPrivateText(field) {
				return 0, errors.New("身份和联系方式请在资料的登记页填写")
			}
		}
		if item.Quote == "" || !strings.Contains(userText, item.Quote) {
			return 0, errors.New("quote 必须来自本轮最近一条用户消息的原话")
		}
		if item.Text == "" || !strings.Contains(item.Quote, item.Text) {
			return 0, errors.New("要点正文必须是原话中的片段")
		}
		if item.Label == "" || !validInvolvement(item.Involvement) {
			return 0, errors.New("请提供短标题和有效的参与程度")
		}
		switch {
		case item.ExperienceID > 0:
			if item.Kind != "" || item.Title != "" || item.Org != "" || item.Period != "" {
				return 0, errors.New("已有经历只需提供经历编号")
			}
		case item.ExperienceID < 0 || !validKind(item.Kind) || item.Title == "":
			return 0, errors.New("请提供已有经历编号，或填写新经历的种类和标题")
		}
	}
	now := at.UnixMilli()
	var count int
	err := db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		row, err := q.IntakeChat(ctx, nullID(conversationID))
		if errors.Is(err, sql.ErrNoRows) {
			row, err = q.IntakeCreate(ctx, sqlitegen.IntakeCreateParams{
				Kind: "chat", Title: "访谈 · " + at.Format("01-02 15:04"), ConversationID: nullID(conversationID),
				Status: "draft", Draft: "{}", CreatedAt: now, UpdatedAt: now,
			})
		}
		if err != nil {
			return nil, err
		}
		d, err := decodeDraft(row)
		if err != nil {
			return nil, err
		}
		if d.ExperienceID == nil {
			d.ExperienceID = make(map[string]int64)
		}
		count = 0
		for _, x := range d.Experiences {
			count += len(x.Claims)
		}
		previous := count
		for _, item := range items {
			index, err := chatExperience(ctx, q, &d, item)
			if err != nil {
				return nil, err
			}
			x := &d.Experiences[index]
			if hasQuote(x.Claims, item) {
				continue
			}
			count++
			if count > maxClaims {
				return nil, errClaims
			}
			x.Claims = append(x.Claims, profile.DraftClaim{
				Ref: fmt.Sprintf("c%d", count), Label: item.Label, Text: item.Text, Quote: item.Quote,
				Involvement: item.Involvement, HasMetric: hasMetric(item.Text),
			})
		}
		if count == previous {
			return nil, nil
		}
		body := setChatSpans(&d)
		if _, err := validateText(body); err != nil {
			return nil, err
		}
		err = saveDraft(ctx, q, row.ID, d, "draft", "", now)
		return []store.Change{{Table: "imports", ID: row.ID}}, err
	})
	if err != nil {
		return 0, err
	}
	return count, nil
}

func chatExperience(ctx context.Context, q *sqlitegen.Queries, d *draftState, item ChatItem) (int, error) {
	if item.ExperienceID > 0 {
		x, err := q.IntakeExperience(ctx, item.ExperienceID)
		if errors.Is(err, sql.ErrNoRows) {
			return 0, errors.New("没有找到指定的经历")
		}
		if err != nil {
			return 0, err
		}
		item.Kind, item.Title, item.Org, item.Period = profile.ExperienceKind(x.Kind), x.Title, x.Org.String, x.Period.String
	}
	for i, x := range d.Experiences {
		same := x.Kind == item.Kind && x.Title == item.Title && x.Org == item.Org && x.Period == item.Period
		existing := d.ExperienceID[x.Ref]
		switch {
		case item.ExperienceID > 0 && existing == item.ExperienceID:
			return i, nil
		case same && existing == 0:
			if item.ExperienceID > 0 {
				d.ExperienceID[x.Ref] = item.ExperienceID
			}
			return i, nil
		case same && item.ExperienceID == 0:
			return i, nil
		}
	}
	index := len(d.Experiences)
	ref := fmt.Sprintf("x%d", index+1)
	d.Experiences = append(d.Experiences, profile.DraftExperience{
		Ref: ref, Kind: item.Kind, Title: item.Title, Org: item.Org, Period: item.Period, Claims: []profile.DraftClaim{},
	})
	if item.ExperienceID > 0 {
		d.ExperienceID[ref] = item.ExperienceID
	}
	return index, nil
}

func hasQuote(claims []profile.DraftClaim, item ChatItem) bool {
	for _, claim := range claims {
		if claim.Text == item.Text && claim.Quote == item.Quote {
			return true
		}
	}
	return false
}

func chatText(d draftState) string {
	return setChatSpans(&d)
}

func setChatSpans(d *draftState) string {
	var body strings.Builder
	utf16 := 0
	for i := range d.Experiences {
		x := &d.Experiences[i]
		for j := range x.Claims {
			c := &x.Claims[j]
			if body.Len() > 0 {
				body.WriteString("\n\n")
				utf16 += 2
			}
			if start := strings.Index(c.Quote, c.Text); start >= 0 {
				position := utf16 + lengthUTF16(c.Quote[:start])
				c.Span = &profile.Span{Start: position, End: position + lengthUTF16(c.Text)}
			}
			body.WriteString(c.Quote)
			utf16 += lengthUTF16(c.Quote)
		}
	}
	return body.String()
}
