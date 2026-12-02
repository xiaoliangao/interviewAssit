package boss

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strconv"
	"strings"

	"cv/internal/jobs"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const badSalaryMap = "boss.salary_font_map_bad"

var salaryRange = regexp.MustCompile(`(?i)^([0-9]+(?:\.[0-9]+)?)(?:\s*[-–~至]\s*([0-9]+(?:\.[0-9]+)?))?\s*(k|千|元\s*/\s*[天月])(?:\s*[·x×]\s*([0-9]+)\s*薪)?$`)

type pay struct {
	amount jobs.Range
	daily  bool
	months string
}

func parsePay(text string) (pay, bool) {
	m := salaryRange.FindStringSubmatch(strings.TrimSpace(text))
	if m == nil {
		return pay{}, false
	}
	lo, err := strconv.ParseFloat(m[1], 64)
	if err != nil || lo <= 0 {
		return pay{}, false
	}
	hi := lo
	if m[2] != "" {
		hi, err = strconv.ParseFloat(m[2], 64)
		if err != nil || hi < lo {
			return pay{}, false
		}
	}
	if strings.HasSuffix(m[3], "月") {
		lo, hi = lo/1000, hi/1000
	}
	return pay{jobs.Range{Min: lo, Max: hi}, strings.HasSuffix(m[3], "天"), m[4]}, true
}

func (v pay) apply(f *jobs.JDFields) {
	if v.daily {
		f.DailyPay = &v.amount
	} else {
		f.Salary = &v.amount
	}
}

// 旧版只存原文。新版即使没读到字体也会传入空字符串，以区别旧记录。
func decodeListSalary(raw string, font *string) (string, bool) {
	if font != nil && !strings.Contains(strings.ToLower(*font), "kanzhun") {
		return "", false
	}
	mapped := strings.Map(func(r rune) rune {
		if r >= '\uE031' && r <= '\uE03A' {
			return '0' + r - '\uE031'
		}
		return r
	}, raw)
	return mapped, mapped != raw
}

type salaryDiagnostics struct {
	log       *slog.Logger
	fontFiles []string
	logged    int
	seen      map[string]bool
	list      bool
	mapBad    bool
}

func (d *salaryDiagnostics) fields(ctx context.Context, id string, c card) *jobs.JDFields {
	f := &jobs.JDFields{Tags: c.Tags}
	if c.City != "" {
		f.Cities = []string{c.City}
	}
	if value, ok := parsePay(c.Salary); ok {
		value.apply(f)
		if d.list {
			if _, mapped := decodeListSalary(c.SalaryRaw, &c.SalaryFont); mapped {
				f.SalaryRaw = c.SalaryRaw
			}
		}
		return f
	}
	if c.SalaryRaw == "" {
		return f
	}
	f.SalaryRaw = c.SalaryRaw
	if d.list && !d.mapBad {
		// 整批详情核对完再采用还原值。
		if text, mapped := decodeListSalary(c.SalaryRaw, &c.SalaryFont); mapped {
			if _, ok := parsePay(text); ok {
				return f
			}
		}
	}
	d.unrecognized(ctx, id, c)
	return f
}

func (d *salaryDiagnostics) unrecognized(ctx context.Context, id string, c card) {
	if d.logged >= 8 || d.seen[id] {
		return
	}
	if d.seen == nil {
		d.seen = make(map[string]bool)
	}
	d.seen[id] = true
	attrs := []slog.Attr{slog.String("external_id", id), slog.String("salary_raw", salaryCodepoints(c.SalaryRaw)), slog.String("salary_font", c.SalaryFont)}
	if d.logged == 0 && d.fontFiles != nil {
		attrs = append(attrs, slog.Any("font_files", d.fontFiles))
	}
	d.log.LogAttrs(ctx, slog.LevelInfo, "薪资未识别", attrs...)
	d.logged++
}

func (run *SearchRun) resolveListSalaries(ctx context.Context, rows []jobs.Posting) error {
	if len(rows) == 0 {
		return nil
	}
	var bad bool
	if err := run.client.db.ReadSetting(ctx, badSalaryMap, &bad); err != nil {
		return err
	}
	d := salaryDiagnostics{log: run.client.log, seen: run.unknown}
	for _, row := range rows {
		f := row.Fields
		if f.Salary != nil || f.DailyPay != nil || f.SalaryRaw == "" {
			continue
		}
		text, mapped := decodeListSalary(f.SalaryRaw, row.SalaryFont)
		if !mapped {
			continue
		}
		if value, ok := parsePay(text); ok {
			if bad {
				font := ""
				if row.SalaryFont != nil {
					font = *row.SalaryFont
				}
				d.unrecognized(ctx, row.ExternalID, card{SalaryRaw: f.SalaryRaw, SalaryFont: font})
			} else {
				value.apply(f)
			}
		}
	}
	return nil
}

func (c *Client) verifySalary(ctx context.Context, id string, listing *jobs.Posting, plain string) error {
	var raw string
	var font *string
	if listing != nil {
		if listing.ExternalID != id {
			return nil
		}
		raw, font = listing.Fields.SalaryRaw, listing.SalaryFont
	} else if c.db != nil {
		// 手动读详情也可用库里同一岗位的列表原文校验。
		err := c.db.ReadTx(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `SELECT json_extract(page_fields,'$.salary_raw'), json_extract(page_fields,'$.salary_font')
				FROM jobs WHERE platform='boss' AND external_id=? AND json_type(page_fields,'$.salary_raw')='text'`, id).Scan(&raw, &font)
		})
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
	}
	decoded, mapped := decodeListSalary(raw, font)
	if !mapped {
		return nil
	}
	a, valid := parsePay(decoded)
	b, plainOK := parsePay(plain)
	if !plainOK {
		return nil
	}
	if !valid || a != b {
		c.log.WarnContext(ctx, "BOSS 薪资字体映射不符", "external_id", id, "list_salary", decoded, "detail_salary", plain)
		return c.db.WriteSetting(ctx, badSalaryMap, true)
	}
	return c.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		result, err := tx.ExecContext(ctx, "DELETE FROM settings WHERE key=?", badSalaryMap)
		if err != nil {
			return nil, err
		}
		n, err := result.RowsAffected()
		if n == 0 || err != nil {
			return nil, err
		}
		return []store.Change{{Table: "settings"}}, nil
	})
}

// RestoreStoredSalaries 只补页面上的金额，保留原文、已解析 JD 和打分记录。
func (c *Client) RestoreStoredSalaries(ctx context.Context) error {
	return c.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		var bad bool
		if err := store.ReadSetting(ctx, sqlitegen.New(tx), badSalaryMap, &bad); err != nil || bad {
			return nil, err
		}
		rows, err := tx.QueryContext(ctx, `SELECT id, json_extract(page_fields,'$.salary_raw'), json_extract(page_fields,'$.salary_font')
			FROM jobs WHERE platform='boss' AND json_type(page_fields,'$.salary_raw')='text'
			AND json_extract(page_fields,'$.salary') IS NULL AND json_extract(page_fields,'$.daily_pay') IS NULL`)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		type patch struct {
			id    int64
			value pay
		}
		var updates []patch
		for rows.Next() {
			var id int64
			var raw string
			var font *string
			if err := rows.Scan(&id, &raw, &font); err != nil {
				return nil, err
			}
			if text, mapped := decodeListSalary(raw, font); mapped {
				if value, ok := parsePay(text); ok {
					updates = append(updates, patch{id, value})
				}
			}
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
		var changes []store.Change
		for _, item := range updates {
			key := "$.salary"
			if item.value.daily {
				key = "$.daily_pay"
			}
			if _, err := tx.ExecContext(ctx, `UPDATE jobs SET page_fields=json_set(page_fields,?,json_object('min',?,'max',?)) WHERE id=?`,
				key, item.value.amount.Min, item.value.amount.Max, item.id); err != nil {
				return nil, err
			}
			changes = append(changes, store.Change{Table: "jobs", ID: item.id})
		}
		return changes, nil
	})
}

func salaryCodepoints(raw string) string {
	var out strings.Builder
	for i, r := range raw {
		if i > 0 {
			out.WriteByte(' ')
		}
		if r < 128 {
			out.WriteRune(r)
		} else {
			fmt.Fprintf(&out, "%U", r)
		}
	}
	return out.String()
}
