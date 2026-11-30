// Package intake 把旧简历、贴文和访谈保存为待确认的建档草稿。
package intake

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"cv/internal/core/llmcall"
	"cv/internal/profile"
	"cv/internal/resume"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const (
	SplitKind = "intake.split"
	maxClaims = 200
	maxText   = 200_000
	maxFile   = 20 << 20
)

type Deps struct {
	DB             *store.DB
	Registry       *store.Registry
	Queue          *tasks.Queue
	Caller         llmcall.Caller
	ReadPDF        resume.ReadPDF
	SaveAttachment func(ctx context.Context, path, kind, title string) (int64, error)
	Now            func() time.Time
	Log            func(ctx context.Context, traceID string, level slog.Level, message string) error
}

type Service struct{ deps Deps }

func New(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	s := &Service{deps: deps}
	deps.Queue.RegisterWith(SplitKind, s.split, tasks.TaskOptions{Network: true})
	return s
}

type Import struct {
	ID             int64              `json:"id"`
	Kind           profile.SourceKind `json:"kind"`
	Title          string             `json:"title"`
	Status         string             `json:"status"`
	Error          string             `json:"error"`
	AttachmentID   int64              `json:"attachment_id,omitempty"`
	ConversationID int64              `json:"conversation_id,omitempty"`
	Dropped        int                `json:"dropped"`
	NameUnmasked   bool               `json:"name_unmasked"`
	CreatedAt      int64              `json:"created_at"`
	UpdatedAt      int64              `json:"updated_at"`
}

type ImportView struct {
	Import
	Text  string    `json:"text"`
	Draft DraftView `json:"draft"`
}

type DraftView struct {
	Experiences []profile.DraftExperience `json:"experiences"`
	Registry    []FieldView               `json:"registry"`
}

type FieldView struct {
	Ref     string        `json:"ref"`
	Key     string        `json:"key"`
	Display string        `json:"display"`
	Span    *profile.Span `json:"span,omitempty"`
	Skip    bool          `json:"skip"`
}

type draftState struct {
	profile.Draft
	Dropped      int              `json:"dropped,omitempty"`
	NameUnmasked bool             `json:"name_unmasked,omitempty"`
	ExperienceID map[string]int64 `json:"experience_ids,omitempty"`
	Confirmed    *Confirmed       `json:"confirmed,omitempty"`
}

type splitParams struct {
	ImportID int64 `json:"import_id"`
}

var (
	errNotFound = errors.New("没有找到这份建档草稿")
	errNotDraft = errors.New("只有待确认的草稿可以修改或确认")
	errTooLong  = errors.New("原文不能超过 20 万字")
	errClaims   = errors.New("一份草稿最多可有 200 条要点")
)

func importSummary(row sqlitegen.Import, d draftState) Import {
	return Import{
		ID: row.ID, Kind: profile.SourceKind(row.Kind), Title: row.Title, Status: row.Status,
		Error: row.Error.String, AttachmentID: row.AttachmentID.Int64, ConversationID: row.ConversationID.Int64,
		Dropped: d.Dropped, NameUnmasked: d.NameUnmasked, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
	}
}

func decodeDraft(row sqlitegen.Import) (draftState, error) {
	var d draftState
	if err := json.Unmarshal([]byte(row.Draft), &d); err != nil {
		return draftState{}, errors.New("无法读取建档草稿")
	}
	if d.Experiences == nil {
		d.Experiences = []profile.DraftExperience{}
	}
	if d.Registry == nil {
		d.Registry = []profile.DraftField{}
	}
	return d, nil
}

func (s *Service) Paste(ctx context.Context, text string) (Import, error) {
	text, err := checkText(text)
	if err != nil {
		return Import{}, err
	}
	return s.createSource(ctx, profile.FromPaste, "贴的文字 · "+s.deps.Now().Format("01-02 15:04"), text, 0)
}

func (s *Service) createSource(ctx context.Context, kind profile.SourceKind, title, body string, attachmentID int64) (Import, error) {
	names, err := s.importNames(ctx, body)
	if err != nil {
		return Import{}, err
	}
	d := draftState{NameUnmasked: len(names) == 0}
	raw, err := json.Marshal(d)
	if err != nil {
		return Import{}, err
	}
	now := s.deps.Now().UnixMilli()
	var row sqlitegen.Import
	err = s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		var err error
		row, err = q.IntakeCreate(ctx, sqlitegen.IntakeCreateParams{
			Kind: string(kind), Title: title, AttachmentID: nullID(attachmentID),
			Draft: string(raw), Status: "reading", CreatedAt: now, UpdatedAt: now,
		})
		if err != nil {
			return nil, err
		}
		name := fmt.Sprintf("%d.txt", row.ID)
		if err := writeOriginal(s.deps.DB.Layout.Imports, name, body); err != nil {
			return nil, errors.New("无法保存建档原文")
		}
		if err := q.IntakeSetPath(ctx, sqlitegen.IntakeSetPathParams{ID: row.ID, TextPath: nullable(name)}); err != nil {
			_ = os.Remove(filepath.Join(s.deps.DB.Layout.Imports, name))
			return nil, err
		}
		params, err := json.Marshal(splitParams{ImportID: row.ID})
		if err != nil {
			_ = os.Remove(filepath.Join(s.deps.DB.Layout.Imports, name))
			return nil, err
		}
		task, err := s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{
			Kind: SplitKind, Params: params, IdempotencyKey: fmt.Sprintf("%s:%d", SplitKind, row.ID),
		})
		if err != nil {
			_ = os.Remove(filepath.Join(s.deps.DB.Layout.Imports, name))
			return nil, err
		}
		return []store.Change{{Table: "imports", ID: row.ID}, {Table: "tasks", ID: task.ID}}, nil
	})
	if err != nil {
		return Import{}, errors.New("无法创建建档草稿")
	}
	return importSummary(row, d), nil
}

func writeOriginal(dir, name, text string) error {
	file, err := os.CreateTemp(dir, ".text-")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, err = file.WriteString(text)
	if err = errors.Join(err, file.Close()); err != nil {
		return err
	}
	return os.Rename(file.Name(), filepath.Join(dir, name))
}

func (s *Service) Imports(ctx context.Context) ([]Import, error) {
	list := []Import{}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := sqlitegen.New(tx).IntakeList(ctx)
		if err != nil {
			return err
		}
		for _, row := range rows {
			d, err := decodeDraft(row)
			if err != nil {
				return err
			}
			list = append(list, importSummary(row, d))
		}
		return nil
	})
	return list, err
}

func (s *Service) read(ctx context.Context, id int64) (sqlitegen.Import, error) {
	var row sqlitegen.Import
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		row, err = importByID(ctx, sqlitegen.New(tx), id)
		return err
	})
	return row, err
}

func importByID(ctx context.Context, q *sqlitegen.Queries, id int64) (sqlitegen.Import, error) {
	row, err := q.IntakeByID(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		err = errNotFound
	}
	return row, err
}

func (s *Service) Get(ctx context.Context, id int64) (ImportView, error) {
	row, err := s.read(ctx, id)
	if err != nil {
		return ImportView{}, err
	}
	d, err := decodeDraft(row)
	if err != nil {
		return ImportView{}, err
	}
	var text string
	switch {
	case row.Status == "discarded":
	case row.Kind == "chat":
		text = chatText(d)
	default:
		text, err = s.readOriginal(row)
		if err != nil {
			return ImportView{}, err
		}
	}
	fields := make([]FieldView, 0, len(d.Registry))
	for _, field := range d.Registry {
		def, _, ok := registryField(field.Key)
		if !ok {
			continue
		}
		fields = append(fields, FieldView{
			Ref: field.Ref, Key: field.Key, Display: displayValue(def, field.Value), Span: field.Span, Skip: field.Skip,
		})
	}
	return ImportView{Import: importSummary(row, d), Text: text, Draft: DraftView{Experiences: d.Experiences, Registry: fields}}, nil
}

func (s *Service) readOriginal(row sqlitegen.Import) (string, error) {
	bytes, err := os.ReadFile(s.originalPath(row.ID))
	if err != nil {
		return "", errors.New("无法读取建档原文")
	}
	return string(bytes), nil
}

func (s *Service) originalPath(id int64) string {
	return filepath.Join(s.deps.DB.Layout.Imports, fmt.Sprintf("%d.txt", id))
}

func (s *Service) Discard(ctx context.Context, id int64) error {
	var file bool
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		row, err := importByID(ctx, q, id)
		if err != nil {
			return nil, err
		}
		if row.Status == "confirmed" {
			return nil, errors.New("已确认的草稿不能丢弃")
		}
		file = row.TextPath.Valid
		if row.Status == "discarded" {
			return nil, nil
		}
		err = q.IntakeDiscard(ctx, sqlitegen.IntakeDiscardParams{ID: id, UpdatedAt: s.deps.Now().UnixMilli()})
		return []store.Change{{Table: "imports", ID: id}}, err
	})
	if err != nil {
		return err
	}
	if file {
		if err := os.Remove(s.originalPath(id)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return errors.New("无法删除建档原文")
		}
	}
	return nil
}

func saveDraft(ctx context.Context, q *sqlitegen.Queries, id int64, d draftState, status, message string, now int64) error {
	raw, err := json.Marshal(d)
	if err != nil {
		return err
	}
	return q.IntakeSave(ctx, sqlitegen.IntakeSaveParams{ID: id, Draft: string(raw), Status: status, Error: nullable(message), UpdatedAt: now})
}

func nullable(value string) sql.NullString {
	return sql.NullString{String: value, Valid: value != ""}
}

func nullID(id int64) sql.NullInt64 {
	return sql.NullInt64{Int64: id, Valid: id > 0}
}

func validKind(kind profile.ExperienceKind) bool {
	switch kind {
	case profile.Work, profile.Project, profile.Award, profile.Education:
		return true
	}
	return false
}

func validInvolvement(value profile.Involvement) bool {
	switch value {
	case "", profile.Lead, profile.Member, profile.Aware:
		return true
	}
	return false
}

func checkText(text string) (string, error) {
	text = strings.TrimPrefix(text, "\ufeff")
	return validateText(text)
}
