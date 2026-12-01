package offers

import (
	"context"
	"database/sql"
	"errors"
	"strconv"

	"cv/internal/apply"
	"cv/internal/profile"
	"cv/internal/store/sqlitegen"
)

type Offer struct {
	ID                int64            `json:"id"`
	ApplicationID     int64            `json:"application_id"`
	ApplicationStatus string           `json:"application_status"`
	JobType           profile.JobType  `json:"job_type"`
	Kind              string           `json:"kind"`
	Title             string           `json:"title"`
	Company           string           `json:"company"`
	Decision          string           `json:"decision"`
	Deadline          *int64           `json:"deadline,omitempty"`
	Fields            map[string]Field `json:"fields"`
}

type Comparison struct {
	Columns []Offer         `json:"columns"`
	Rows    []ComparisonRow `json:"rows"`
}

type ComparisonRow struct {
	Key   string           `json:"key"`
	Label string           `json:"label"`
	Cells []ComparisonCell `json:"cells"`
}

type ComparisonCell struct {
	OfferID         int64  `json:"offer_id"`
	Value           *Field `json:"value,omitempty"`
	Best            bool   `json:"best,omitempty"`
	NearestDeadline bool   `json:"nearest_deadline,omitempty"`
}

func integer(n int64) string { return strconv.FormatInt(n, 10) }

func offerView(row sqlitegen.Offer, status, title, company string, fields map[string]Field) Offer {
	view := Offer{ID: row.ID, ApplicationID: row.ApplicationID, JobType: profile.JobType(row.JobType),
		Kind: "offer", ApplicationStatus: status, Title: title, Company: company, Decision: row.Decision, Fields: fields}
	switch apply.Status(status) {
	case apply.StatusIntent:
		view.Kind = "intent"
	case apply.StatusAccepted, apply.StatusDeclined:
		view.Decision = status
	}
	if row.Deadline.Valid {
		view.Deadline = &row.Deadline.Int64
	}
	return view
}

// Compare 的 targetID 可为 0，表示同一求职类型的全部方向。
func (s *Service) Compare(ctx context.Context, jobType profile.JobType, targetID int64) (Comparison, error) {
	dim, ok := dimensions[jobType]
	if !ok || targetID < 0 {
		return Comparison{}, errors.New("求职类型或方向无效")
	}
	rows := make([]dimension, 0, len(dim)+2)
	for _, d := range dim {
		switch d.key {
		case "monthly_pay":
			d = dimension{"monthly_pay", d.label + " × 月数", "CNY", 1}
		case "salary_months":
			continue
		}
		rows = append(rows, d)
	}
	rows = append(rows, targetDimension, deadlineDimension)
	result := Comparison{Columns: []Offer{}, Rows: make([]ComparisonRow, 0, len(rows))}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		data, err := sqlitegen.New(tx).OfferComparison(ctx, sqlitegen.OfferComparisonParams{JobType: string(jobType), TargetID: targetID})
		if err != nil {
			return err
		}
		for _, row := range data {
			fields := map[string]Field{}
			if err := parseRaw(row.Fields, &fields); err != nil {
				return err
			}
			if fields == nil {
				fields = map[string]Field{}
			}
			delete(fields, "target_match")
			if row.ScoreID != 0 && row.TargetScore >= 0 {
				score := float64(row.TargetScore)
				fields["target_match"] = Field{Text: integer(row.TargetScore) + " 分", Number: &score, Unit: "分",
					Sources: []Source{{Kind: "job_score", JobScoreID: row.ScoreID}}}
			}
			result.Columns = append(result.Columns, offerView(sqlitegen.Offer{
				ID: row.ID, ApplicationID: row.ApplicationID, JobType: row.JobType, Deadline: row.Deadline, Decision: row.Decision,
			}, row.ApplicationStatus, row.Title, row.Company, fields))
		}
		return nil
	})
	if err != nil {
		return Comparison{}, err
	}
	now := s.deps.Now().UnixMilli()
	for _, d := range rows {
		row := ComparisonRow{Key: d.key, Label: d.label, Cells: make([]ComparisonCell, len(result.Columns))}
		var nearest int64
		var best *float64
		var estimate bool
		var mixedBasis bool
		comparable := 0
		for i, offer := range result.Columns {
			row.Cells[i].OfferID = offer.ID
			if field := comparisonField(offer, d); field.Text != "" {
				row.Cells[i].Value = &field
				if d.best != 0 && field.Number != nil && field.Unit == d.unit {
					if comparable == 0 {
						estimate = field.Estimate
					} else if estimate != field.Estimate {
						mixedBasis = true
					}
					comparable++
					if best == nil || (*field.Number-*best)*float64(d.best) > 0 {
						best = field.Number
					}
				}
			}
			if d.key == "deadline" && offer.Deadline != nil && pendingOffer(offer) && *offer.Deadline >= now &&
				(nearest == 0 || *offer.Deadline < nearest) {
				nearest = *offer.Deadline
			}
		}
		for i, offer := range result.Columns {
			cell := &row.Cells[i]
			cell.Best = !mixedBasis && comparable > 1 && cell.Value != nil && cell.Value.Number != nil && cell.Value.Unit == d.unit && *cell.Value.Number == *best
			cell.NearestDeadline = nearest != 0 && pendingOffer(offer) && offer.Deadline != nil && *offer.Deadline == nearest
		}
		result.Rows = append(result.Rows, row)
	}
	return result, nil
}

func comparisonField(offer Offer, d dimension) Field {
	pay := offer.Fields[d.key]
	if d.key != "monthly_pay" {
		return pay
	}
	months := offer.Fields["salary_months"]
	if pay.Text == "" && months.Text == "" {
		return Field{}
	}
	payText, monthsText := pay.Text, months.Text
	if payText == "" {
		payText = "未填写"
	}
	if monthsText == "" {
		monthsText = "未填写"
	}
	field := Field{Text: payText + " × " + monthsText, Sources: append(append([]Source{}, pay.Sources...), months.Sources...)}
	if pay.Number != nil && months.Number != nil {
		annual := *pay.Number * *months.Number
		field.Number, field.Unit, field.Calculation = &annual, "CNY", "按月薪 × 发薪月数比较"
	}
	return field
}

func pendingOffer(offer Offer) bool {
	return offer.Decision == "pending" && (offer.ApplicationStatus == string(apply.StatusOffer) || offer.ApplicationStatus == string(apply.StatusIntent))
}
