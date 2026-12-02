package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"
	"unicode/utf8"

	"cv/internal/store/sqlitegen"
)

func (db *DB) GetSetting(ctx context.Context, key string) (json.RawMessage, error) {
	value, err := db.read.GetSetting(ctx, key)
	return json.RawMessage(value), err
}

func (db *DB) PutSetting(ctx context.Context, key string, value json.RawMessage) error {
	_, err := db.write.PutSetting(ctx, sqlitegen.PutSettingParams{
		Key: key, Value: string(value), UpdatedAt: time.Now().UnixMilli(),
	})
	if err == nil {
		db.publish(Change{Table: "settings"})
	}
	return err
}

func (db *DB) InsertUsage(ctx context.Context, input sqlitegen.InsertUsageParams) (int64, error) {
	if input.CreatedAt == 0 {
		input.CreatedAt = time.Now().UnixMilli()
	}
	id, err := db.write.InsertUsage(ctx, input)
	if err == nil {
		db.publish(Change{Table: "usage", ID: id})
	}
	return id, err
}

func (db *DB) MonthlyModelUsage(ctx context.Context, month time.Time) (sqlitegen.MonthlyModelUsageRow, error) {
	start := time.Date(month.Year(), month.Month(), 1, 0, 0, 0, 0, month.Location())
	return db.read.MonthlyModelUsage(ctx, sqlitegen.MonthlyModelUsageParams{
		MonthStart: start.UnixMilli(), MonthEnd: start.AddDate(0, 1, 0).UnixMilli(),
	})
}

// RemoveObsoleteBilling 清理旧设置，并撤下仍待处理的费用上限卡片。
func (db *DB) RemoveObsoleteBilling(ctx context.Context, now time.Time) error {
	return db.Write(ctx, func(tx *sql.Tx) ([]Change, error) {
		q := sqlitegen.New(tx)
		removed, err := q.DeleteObsoleteBillingSettings(ctx)
		if err != nil {
			return nil, err
		}
		ids, err := q.CloseObsoleteBudgetCards(ctx, sql.NullInt64{Int64: now.UnixMilli(), Valid: true})
		if err != nil {
			return nil, err
		}
		var changes []Change
		if removed > 0 {
			changes = append(changes, Change{Table: "settings"})
		}
		for _, id := range ids {
			changes = append(changes, Change{Table: "proposals", ID: id})
		}
		return changes, nil
	})
}

func (db *DB) RecordExternal(ctx context.Context, conversationID int64, parentID int64, parsed json.RawMessage, raw string) (int64, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(parsed, &fields); err != nil || fields == nil {
		return 0, errors.New("外部内容的解析结果必须是 JSON 对象")
	}
	details, err := json.Marshal(struct {
		Raw string `json:"raw"`
	}{raw})
	if err != nil {
		return 0, err
	}
	id, err := db.write.InsertExternalItem(ctx, sqlitegen.InsertExternalItemParams{
		ConversationID: conversationID, ParentID: nullID(parentID), Content: string(parsed),
		Details: NullString(string(details)), CreatedAt: time.Now().UnixMilli(),
	})
	if err == nil {
		db.publish(Change{Table: "conversation_items", ID: id})
	}
	return id, err
}

// ExportClaims 只从读池取值，调用方决定导出的目标文件。
func (db *DB) ExportClaims(ctx context.Context, out io.Writer) error {
	rows, err := db.read.ExportClaims(ctx)
	if err != nil {
		return err
	}
	var md strings.Builder
	md.WriteString("# 经历要点\n")
	var experienceID, claimID int64
	for i, row := range rows {
		if i == 0 || experienceID != row.ExperienceID {
			fmt.Fprintf(&md, "\n## %s\n\n", markdown(row.Title))
			fmt.Fprintf(&md, "类别：%s", markdown(row.Kind))
			for _, field := range []string{row.Org.String, row.Period.String} {
				if field != "" {
					fmt.Fprintf(&md, " · %s", markdown(field))
				}
			}
			md.WriteString("\n")
			experienceID = row.ExperienceID
		}
		if i == 0 || claimID != row.ClaimID {
			fmt.Fprintf(&md, "\n- **%s** %s\n", markdown(row.Code), markdown(row.Text))
			fmt.Fprintf(&md, "  - 状态：%s\n", markdown(row.Status))
			if row.Involvement.Valid {
				fmt.Fprintf(&md, "  - 参与程度：%s\n", markdown(row.Involvement.String))
			}
			if row.HasMetric != 0 {
				md.WriteString("  - 有量化数据\n")
			}
			claimID = row.ClaimID
		}
		if row.SourceID.Valid {
			fmt.Fprintf(&md, "  - 出处（%s）：%s", markdown(row.SourceKind.String), markdown(row.Ref.String))
			if row.Excerpt.Valid {
				fmt.Fprintf(&md, " · %s", markdown(row.Excerpt.String))
			}
			md.WriteString("\n")
		}
	}
	_, err = io.WriteString(out, md.String())
	return err
}

var markdownEscapes = strings.NewReplacer(
	"\\", "\\\\", "`", "\\`", "*", "\\*", "_", "\\_", "[", "\\[", "]", "\\]",
	"<", "&lt;", ">", "&gt;", "&", "&amp;", "\r\n", "<br>", "\r", "<br>", "\n", "<br>",
)

func markdown(s string) string {
	return markdownEscapes.Replace(s)
}

type Job struct {
	ID         int64   `json:"id"`
	Platform   string  `json:"platform"`
	ExternalID string  `json:"external_id"`
	CompanyID  int64   `json:"company_id"`
	Title      string  `json:"title"`
	City       *string `json:"city"`
	Status     string  `json:"status"`
	FetchedAt  int64   `json:"fetched_at"`
}

func (db *DB) ListJobs(ctx context.Context) ([]Job, error) {
	rows, err := db.read.ListJobs(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]Job, 0, len(rows))
	for _, row := range rows {
		out = append(out, job(row))
	}
	return out, nil
}

func (db *DB) SearchJobs(ctx context.Context, search string, limit int64) ([]Job, error) {
	search = strings.TrimSpace(search)
	if limit <= 0 || search == "" {
		return []Job{}, nil
	}
	if utf8.RuneCountInString(search) < 3 {
		escape := strings.NewReplacer("!", "!!", "%", "!%", "_", "!_")
		rows, err := db.read.SearchJobsLIKE(ctx, sqlitegen.SearchJobsLIKEParams{
			Pattern: "%" + escape.Replace(search) + "%", MaxRows: limit,
		})
		if err != nil {
			return nil, err
		}
		out := make([]Job, 0, len(rows))
		for _, row := range rows {
			out = append(out, job(sqlitegen.ListJobsRow(row)))
		}
		return out, nil
	}
	rows, err := db.read.SearchJobsFTS(ctx, sqlitegen.SearchJobsFTSParams{
		Query: `"` + strings.ReplaceAll(search, `"`, `""`) + `"`, MaxRows: limit,
	})
	if err != nil {
		return nil, err
	}
	out := make([]Job, 0, len(rows))
	for _, row := range rows {
		out = append(out, job(sqlitegen.ListJobsRow(row)))
	}
	return out, nil
}

func job(row sqlitegen.ListJobsRow) Job {
	out := Job{
		ID: row.ID, Platform: row.Platform, ExternalID: row.ExternalID, CompanyID: row.CompanyID,
		Title: row.Title, Status: row.Status, FetchedAt: row.FetchedAt,
	}
	if row.City.Valid {
		out.City = &row.City.String
	}
	return out
}
