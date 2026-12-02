package profile

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"cv/internal/core/proposals"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const currentTargetKey = "profile.current_target"
const CardTarget = "change.target"
const CardCreateTarget = "create.target"

var errDuplicateTarget = errors.New("已有同名求职方向，请修改现有方向")

type Target struct {
	ID        int64          `json:"id"`
	Name      string         `json:"name"`
	JobType   JobType        `json:"job_type"`
	Prefs     map[string]any `json:"prefs"`
	MasterID  int64          `json:"master_id"`
	Ordinal   int            `json:"ordinal"`
	CreatedAt int64          `json:"created_at"`
	UpdatedAt int64          `json:"updated_at"`
}

type TargetEdit struct {
	Name    *string        `json:"name,omitempty"`
	JobType *JobType       `json:"job_type,omitempty"`
	Prefs   map[string]any `json:"prefs"`
}

func validJobType(jobType JobType) bool {
	return jobType == Campus || jobType == Intern || jobType == Social
}

func fieldsFor(jobType JobType) map[string]PrefField {
	fields := make(map[string]PrefField, len(PrefFields))
	for _, field := range PrefFields {
		if len(field.JobTypes) == 0 || slices.Contains(field.JobTypes, jobType) {
			fields[field.Key] = field
		}
	}
	return fields
}

func decodePrefs(raw []byte) (map[string]any, error) {
	prefs := make(map[string]any)
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if err := decoder.Decode(&prefs); err != nil || prefs == nil {
		return nil, errors.New("求职目标字段须为有效的 JSON 对象")
	}
	return prefs, nil
}

func validatePrefs(jobType JobType, input map[string]any) (map[string]any, error) {
	raw, err := json.Marshal(input)
	if err != nil {
		return nil, errors.New("求职目标字段格式无效")
	}
	prefs, err := decodePrefs(raw)
	if err != nil {
		return nil, err
	}
	fields := fieldsFor(jobType)
	for _, key := range slices.Sorted(maps.Keys(prefs)) {
		// 报错写明是哪个字段、可用哪些、该是什么格式（12-01 改）：助手按报错改卡片，原来只说「不支持的字段」，
		// 模型把 cities 写成 city 后连发三次同样的卡片
		field, ok := fields[key]
		if !ok {
			return nil, fmt.Errorf("不支持字段 %s；这种求职类型可用的字段：%s", key, strings.Join(slices.Sorted(maps.Keys(fields)), "、"))
		}
		if !validPrefValue(field, prefs[key]) {
			return nil, fmt.Errorf("「%s」（%s）的格式无效，应为%s", field.Label, key, prefFormat(field))
		}
	}
	return prefs, nil
}

// prefFormat 是报错里说明的字段格式
func prefFormat(field PrefField) string {
	switch field.Kind {
	case "list":
		return `文字数组，如 ["上海"]`
	case "number":
		return "数字"
	case "date":
		return "YYYY-MM-DD 日期"
	case "month":
		return "YYYY-MM 月份"
	case "bool":
		return "true 或 false"
	case "choice":
		return "以下之一：" + strings.Join(field.Options, "、")
	case "range":
		return `数字区间，如 {"min":25,"max":30}`
	default:
		return "文字"
	}
}

func validPrefValue(field PrefField, value any) bool {
	switch field.Kind {
	case "list":
		items, ok := value.([]any)
		return ok && !slices.ContainsFunc(items, func(item any) bool {
			_, text := item.(string)
			return !text
		})
	case "range":
		bounds, ok := value.(map[string]any)
		if !ok || len(bounds) != 2 {
			return false
		}
		lower, hasLower := prefNumber(bounds["min"])
		upper, hasUpper := prefNumber(bounds["max"])
		return hasLower && hasUpper && lower <= upper
	case "number":
		_, ok := prefNumber(value)
		return ok
	case "bool":
		_, ok := value.(bool)
		return ok
	case "text", "choice", "date", "month":
		text, ok := value.(string)
		if !ok {
			return false
		}
		switch field.Kind {
		case "choice":
			return slices.Contains(field.Options, text)
		case "date":
			return validPrefDate("2006-01-02", text)
		case "month":
			return validPrefDate("2006-01", text)
		default:
			return true
		}
	}
	return false
}

func prefNumber(value any) (float64, bool) {
	number, ok := value.(json.Number)
	if !ok {
		return 0, false
	}
	parsed, err := number.Float64()
	return parsed, err == nil
}

func validPrefDate(layout, value string) bool {
	date, err := time.Parse(layout, value)
	return err == nil && date.Year() > 0 && date.Format(layout) == value
}

func (s *Service) Targets(ctx context.Context) ([]Target, error) {
	targets := make([]Target, 0)
	err := s.read(ctx, func(q *sqlitegen.Queries) error {
		rows, err := q.ProfileTargets(ctx)
		if err != nil {
			return err
		}
		for i, row := range rows {
			prefs, err := decodePrefs([]byte(row.Prefs))
			if err != nil {
				return err
			}
			targets = append(targets, Target{
				ID: row.ID, Name: row.Name, JobType: JobType(row.JobType), Prefs: prefs,
				MasterID: row.MasterID, Ordinal: i + 1, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
			})
		}
		return nil
	})
	return targets, err
}

func (s *Service) CreateTarget(ctx context.Context, name string, jobType JobType, prefs ...map[string]any) (Target, error) {
	if len(prefs) > 1 {
		return Target{}, errors.New("新建方向只接受一组求职目标字段")
	}
	var fields map[string]any
	if len(prefs) == 1 {
		fields = prefs[0]
	}
	var target Target
	err := s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		created, changes, err := s.createTarget(ctx, q, name, jobType, fields)
		if err != nil {
			return nil, err
		}
		active, err := q.ProfileTargets(ctx)
		if err != nil {
			return nil, err
		}
		created.Ordinal = slices.IndexFunc(active, func(item sqlitegen.ProfileTargetsRow) bool {
			return item.ID == created.ID
		}) + 1
		target = created
		return changes, nil
	})
	if err != nil {
		return Target{}, err
	}
	return target, nil
}

func (s *Service) createTarget(ctx context.Context, q *sqlitegen.Queries, name string, jobType JobType, prefs map[string]any) (Target, []store.Change, error) {
	name = strings.TrimSpace(name)
	prefs, err := checkNewTarget(ctx, q, name, jobType, prefs)
	if err != nil {
		return Target{}, nil, err
	}
	current, err := currentTarget(ctx, q)
	if err != nil {
		return Target{}, nil, err
	}
	now := s.now().UnixMilli()
	row, err := q.ProfileCreateTarget(ctx, sqlitegen.ProfileCreateTargetParams{
		Name: name, JobType: string(jobType), CreatedAt: now, UpdatedAt: now,
	})
	if err != nil {
		return Target{}, nil, err
	}
	if len(prefs) > 0 {
		raw, err := json.Marshal(prefs)
		if err != nil {
			return Target{}, nil, err
		}
		if err := q.ProfileUpdateTarget(ctx, sqlitegen.ProfileUpdateTargetParams{
			ID: row.ID, Name: name, JobType: string(jobType), Prefs: string(raw), UpdatedAt: now,
		}); err != nil {
			return Target{}, nil, err
		}
	}
	masterID, err := q.ProfileCreateMaster(ctx, sqlitegen.ProfileCreateMasterParams{
		TargetID: row.ID, Title: name + " · 母版", CreatedAt: now, UpdatedAt: now,
	})
	if err != nil {
		return Target{}, nil, err
	}
	target := Target{
		ID: row.ID, Name: name, JobType: jobType, Prefs: prefs, MasterID: masterID,
		CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
	}
	changes := []store.Change{{Table: "targets", ID: target.ID}, {Table: "resume_versions", ID: target.MasterID}}
	if current == 0 {
		if err := s.setCurrentTarget(ctx, q, target.ID); err != nil {
			return Target{}, nil, err
		}
		changes = append(changes, store.Change{Table: "settings"})
	}
	return target, changes, nil
}

func checkNewTarget(ctx context.Context, q *sqlitegen.Queries, name string, jobType JobType, prefs map[string]any) (map[string]any, error) {
	if name == "" {
		return nil, errors.New("请输入方向名称")
	}
	if !validJobType(jobType) {
		return nil, errors.New("请选择求职类型：campus（校招）、intern（实习）或 social（社招）")
	}
	if prefs == nil {
		prefs = map[string]any{}
	}
	fields, err := validatePrefs(jobType, prefs)
	if err != nil {
		return nil, err
	}
	active, err := q.ProfileTargets(ctx)
	if err != nil {
		return nil, err
	}
	if slices.ContainsFunc(active, func(row sqlitegen.ProfileTargetsRow) bool { return row.Name == name }) {
		return nil, errDuplicateTarget
	}
	return fields, nil
}

func (s *Service) UpdateTarget(ctx context.Context, id int64, edit TargetEdit) error {
	return s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		row, err := q.ProfileTarget(ctx, id)
		if err != nil {
			return nil, err
		}
		name, jobType := row.Name, JobType(row.JobType)
		if edit.Name != nil {
			name = strings.TrimSpace(*edit.Name)
			if name == "" {
				return nil, errors.New("方向名称不能为空")
			}
		}
		if edit.JobType != nil {
			jobType = *edit.JobType
			if !validJobType(jobType) {
				return nil, errors.New("求职类型无效")
			}
		}
		prefs, err := decodePrefs([]byte(row.Prefs))
		if err != nil {
			return nil, err
		}
		if edit.Prefs != nil {
			prefs, err = validatePrefs(jobType, edit.Prefs)
			if err != nil {
				return nil, err
			}
		} else if jobType != JobType(row.JobType) {
			allowed := fieldsFor(jobType)
			maps.DeleteFunc(prefs, func(key string, _ any) bool {
				_, ok := allowed[key]
				return !ok
			})
		}
		return s.saveTarget(ctx, q, row, name, jobType, prefs)
	})
}

func (s *Service) saveTarget(ctx context.Context, q *sqlitegen.Queries, row sqlitegen.Target, name string, jobType JobType, prefs map[string]any) ([]store.Change, error) {
	raw, err := json.Marshal(prefs)
	if err != nil {
		return nil, err
	}
	now := max(s.now().UnixMilli(), row.UpdatedAt+1)
	err = q.ProfileUpdateTarget(ctx, sqlitegen.ProfileUpdateTargetParams{
		ID: row.ID, Name: name, JobType: string(jobType), Prefs: string(raw), UpdatedAt: now,
	})
	return []store.Change{{Table: "targets", ID: row.ID}}, err
}

func (s *Service) ArchiveTarget(ctx context.Context, id int64) error {
	return s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		row, err := q.ProfileTarget(ctx, id)
		if err != nil {
			return nil, err
		}
		now := max(s.now().UnixMilli(), row.UpdatedAt+1)
		_, err = q.ProfileArchiveTarget(ctx, sqlitegen.ProfileArchiveTargetParams{
			ID: id, ArchivedAt: sql.NullInt64{Int64: now, Valid: true}, UpdatedAt: now,
		})
		return []store.Change{{Table: "targets", ID: id}}, err
	})
}

func currentTarget(ctx context.Context, q *sqlitegen.Queries) (int64, error) {
	var selected int64
	if err := setting(ctx, q, currentTargetKey, &selected); err != nil {
		return 0, err
	}
	if selected != 0 {
		_, err := q.ProfileTarget(ctx, selected)
		if !errors.Is(err, sql.ErrNoRows) {
			return selected, err
		}
	}
	targets, err := q.ProfileTargets(ctx)
	if err != nil || len(targets) == 0 {
		return 0, err
	}
	return targets[0].ID, nil
}

func (s *Service) CurrentTarget(ctx context.Context) (int64, error) {
	var id int64
	err := s.read(ctx, func(q *sqlitegen.Queries) error {
		var err error
		id, err = currentTarget(ctx, q)
		return err
	})
	return id, err
}

func (s *Service) SetCurrentTarget(ctx context.Context, id int64) error {
	return s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		if _, err := q.ProfileTarget(ctx, id); err != nil {
			return nil, err
		}
		return []store.Change{{Table: "settings"}}, s.setCurrentTarget(ctx, q, id)
	})
}

func (s *Service) setCurrentTarget(ctx context.Context, q *sqlitegen.Queries, id int64) error {
	_, err := q.PutSetting(ctx, sqlitegen.PutSettingParams{
		Key: currentTargetKey, Value: strconv.FormatInt(id, 10), UpdatedAt: s.now().UnixMilli(),
	})
	return err
}

type targetPayload struct {
	TargetID *int64         `json:"target_id,omitempty"`
	Prefs    map[string]any `json:"prefs"`
}

func targetCardEdit(ctx context.Context, q *sqlitegen.Queries, item proposals.Item) (sqlitegen.Target, map[string]any, error) {
	var payload targetPayload
	decoder := json.NewDecoder(bytes.NewReader(item.Payload))
	decoder.DisallowUnknownFields()
	decoder.UseNumber()
	if err := decoder.Decode(&payload); err != nil || len(payload.Prefs) == 0 {
		return sqlitegen.Target{}, nil, errors.New("求职目标卡片需要至少一个有效字段")
	}

	var id int64
	if payload.TargetID == nil {
		var err error
		id, err = currentTarget(ctx, q)
		if err != nil {
			return sqlitegen.Target{}, nil, err
		}
	} else {
		id = *payload.TargetID
	}
	if id <= 0 || (item.Target != "" && item.Target != fmt.Sprintf("targets/%d", id)) {
		return sqlitegen.Target{}, nil, errors.New("求职目标卡片的方向无效或已变化")
	}
	row, err := q.ProfileTarget(ctx, id)
	if err != nil {
		return row, nil, err
	}
	prefs, err := validatePrefs(JobType(row.JobType), payload.Prefs)
	return row, prefs, err
}

type createTargetPayload struct {
	Name    string         `json:"name"`
	JobType JobType        `json:"job_type"`
	Prefs   map[string]any `json:"prefs"`
}

func targetCardCreate(item proposals.Item) (createTargetPayload, error) {
	payload := createTargetPayload{Prefs: map[string]any{}}
	decoder := json.NewDecoder(bytes.NewReader(item.Payload))
	decoder.DisallowUnknownFields()
	decoder.UseNumber()
	if err := decoder.Decode(&payload); err != nil {
		return payload, errors.New("新建求职方向卡片的内容无效")
	}
	payload.Name = strings.TrimSpace(payload.Name)
	if item.Target != "" || item.TargetUpdatedAt != 0 {
		return payload, errors.New("新建求职方向卡片的 target 和 target_updated_at 须留空")
	}
	if payload.Prefs == nil {
		return payload, errors.New("求职目标字段须为有效的 JSON 对象")
	}
	return payload, nil
}

// CheckCreateTargetCard 供提卡与审批共用，让模型能在提卡前拿到校验结果。
func CheckCreateTargetCard(ctx context.Context, tx *sql.Tx, item proposals.Item) error {
	payload, err := targetCardCreate(item)
	if err != nil {
		return err
	}
	_, err = checkNewTarget(ctx, sqlitegen.New(tx), payload.Name, payload.JobType, payload.Prefs)
	if errors.Is(err, errDuplicateTarget) {
		return errors.New("已有同名求职方向，请改用改求职目标卡片")
	}
	return err
}

func (s *Service) executeCreateTargetCard(ctx context.Context, tx *sql.Tx, item proposals.Item) (proposals.Execution, error) {
	q := sqlitegen.New(tx)
	payload, err := targetCardCreate(item)
	if err != nil {
		return proposals.Execution{}, err
	}
	target, changes, err := s.createTarget(ctx, q, payload.Name, payload.JobType, payload.Prefs)
	if err != nil {
		return proposals.Execution{}, err
	}
	return proposals.Execution{Message: fmt.Sprintf("已新建求职方向「%s」", target.Name), Changes: changes}, nil
}

func (s *Service) CardHandlers() map[string]proposals.Handler {
	return map[string]proposals.Handler{
		CardCreateTarget: {Check: CheckCreateTargetCard, Execute: s.executeCreateTargetCard},
		CardTarget: {
			Check: func(ctx context.Context, tx *sql.Tx, item proposals.Item) error {
				_, _, err := targetCardEdit(ctx, sqlitegen.New(tx), item)
				return err
			},
			Execute: func(ctx context.Context, tx *sql.Tx, item proposals.Item) (proposals.Execution, error) {
				q := sqlitegen.New(tx)
				row, patch, err := targetCardEdit(ctx, q, item)
				if err != nil {
					return proposals.Execution{}, err
				}
				prefs, err := decodePrefs([]byte(row.Prefs))
				if err != nil {
					return proposals.Execution{}, err
				}
				maps.Copy(prefs, patch)
				changes, err := s.saveTarget(ctx, q, row, row.Name, JobType(row.JobType), prefs)
				return proposals.Execution{Message: "已更新求职目标", Changes: changes}, err
			},
		},
	}
}
