package applications

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"cv/internal/apply"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

const (
	SnapshotJD       = "jd"
	SnapshotResume   = "resume"
	SnapshotForm     = "form"
	SnapshotGreeting = "greeting"
)

type Snapshot struct {
	ID              int64  `json:"id"`
	ApplicationID   int64  `json:"application_id"`
	Kind            string `json:"kind"`
	Origin          string `json:"origin"`
	Version         int64  `json:"version"`
	SHA256          string `json:"sha256"`
	HasRedactedText bool   `json:"has_redacted_text"`
	HasTypstSource  bool   `json:"has_typst_source"`
	TemplateVersion string `json:"template_version,omitempty"`
	EngineVersion   string `json:"engine_version,omitempty"`
	CreatedAt       int64  `json:"created_at"`
}

func snapshotView(row sqlitegen.Snapshot) Snapshot {
	return Snapshot{
		ID: row.ID, ApplicationID: row.ApplicationID, Kind: row.Kind, Origin: row.Origin,
		Version: row.Version, SHA256: row.Sha256, HasRedactedText: row.TextPath.Valid,
		HasTypstSource: row.SourcePath.Valid, TemplateVersion: row.TemplateVersion.String,
		EngineVersion: row.EngineVersion.String, CreatedAt: row.CreatedAt,
	}
}

func snapshotKind(kind string) bool {
	return kind == SnapshotJD || kind == SnapshotResume || kind == SnapshotForm || kind == SnapshotGreeting
}

func (s *Service) Freeze(ctx context.Context, in apply.FreezeInput) error {
	if in.Resume != nil && in.Resume.VersionID > 0 {
		app, err := s.Get(ctx, in.ApplicationID)
		if err != nil {
			return err
		}
		if err := s.checkVersion(ctx, in.Resume.VersionID, app.TargetID); err != nil {
			return err
		}
		if s.deps.Resumes == nil {
			return errors.New("简历服务不可用")
		}
	}
	parts, err := s.snapshotInputs(ctx, in)
	if err != nil {
		return err
	}
	for _, part := range parts {
		if _, err := s.deps.DB.SaveSnapshot(ctx, part); err != nil {
			return err
		}
	}
	if in.Resume != nil && in.Resume.VersionID > 0 {
		return s.markResumeFrozen(ctx, in.ApplicationID, in.Resume.VersionID)
	}
	return nil
}

func (s *Service) snapshotInputs(ctx context.Context, in apply.FreezeInput) ([]store.SnapshotInput, error) {
	var parts []store.SnapshotInput
	if in.ApplicationID <= 0 {
		return nil, errors.New("快照需要投递编号")
	}
	if in.JD != "" {
		jd := store.SnapshotInput{ApplicationID: in.ApplicationID, Kind: SnapshotJD, Body: []byte(in.JD)}
		if s.deps.Caller != nil {
			text, err := s.mask(ctx, in.JD)
			if err != nil {
				return nil, err
			}
			jd.RedactedText = []byte(text)
		}
		parts = append(parts, jd)
	}
	if in.Resume != nil {
		if len(in.Resume.PDF) == 0 {
			return nil, errors.New("简历快照缺少 PDF")
		}
		part := store.SnapshotInput{
			ApplicationID: in.ApplicationID, Kind: SnapshotResume, Body: in.Resume.PDF,
			TypstSource: in.Resume.TypstSource, TemplateVersion: in.Resume.TemplateVersion,
			EngineVersion: in.Resume.EngineVersion,
		}
		if s.deps.ReadPDF != nil && s.deps.Caller != nil {
			pdf, err := s.deps.ReadPDF(ctx, in.Resume.PDF)
			if err != nil {
				return nil, errors.New("无法读取简历快照")
			}
			masked, err := s.mask(ctx, resumeHeader(pdfPageText(pdf)))
			if err != nil {
				return nil, err
			}
			part.RedactedText = []byte(masked)
		}
		parts = append(parts, part)
	}
	if len(in.Form) != 0 {
		if !json.Valid(in.Form) {
			return nil, errors.New("表单快照不是有效的 JSON")
		}
		parts = append(parts, store.SnapshotInput{ApplicationID: in.ApplicationID, Kind: SnapshotForm, Body: in.Form})
	}
	if in.Greeting != nil {
		raw, err := json.Marshal(GreetingSnapshot{Text: in.Greeting.Text, ImagePNG: in.Greeting.Image})
		if err != nil {
			return nil, err
		}
		parts = append(parts, store.SnapshotInput{ApplicationID: in.ApplicationID, Kind: SnapshotGreeting, Body: raw})
	}
	return parts, nil
}

type GreetingSnapshot struct {
	Text     string `json:"text"`
	ImagePNG []byte `json:"image_png,omitempty"`
}

func (s *Service) markResumeFrozen(ctx context.Context, appID, versionID int64) error {
	if s.deps.Resumes == nil {
		return errors.New("简历服务不可用")
	}
	if err := s.deps.Resumes.Freeze(ctx, versionID); err != nil {
		return err
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		return s.attachVersion(ctx, sqlitegen.New(tx), appID, versionID)
	})
}

func (s *Service) attachVersion(ctx context.Context, q *sqlitegen.Queries, appID, versionID int64) ([]store.Change, error) {
	count, err := q.ApplicationUpdateResume(ctx, sqlitegen.ApplicationUpdateResumeParams{
		ID: appID, ResumeVersionID: sql.NullInt64{Int64: versionID, Valid: versionID > 0},
		NowMs: s.deps.Now().UnixMilli(),
	})
	if err != nil || count == 0 {
		return nil, err
	}
	return []store.Change{{Table: "applications", ID: appID}}, nil
}

type Versions struct {
	Kind     string     `json:"kind"`
	Selected *int64     `json:"selected_id"`
	Items    []Snapshot `json:"items"`
}

func selectionKey(appID int64, kind string) string {
	return settingKey("apply.snapshot."+kind, appID)
}

func (s *Service) Versions(ctx context.Context, appID int64, kind string) (Versions, error) {
	result := Versions{Kind: kind, Items: []Snapshot{}}
	if !snapshotKind(kind) {
		return result, errors.New("快照类型无效")
	}
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		if _, err := q.ApplicationGet(ctx, appID); err != nil {
			return err
		}
		var err error
		result, err = versions(ctx, q, appID, kind)
		return err
	})
	return result, err
}

func versions(ctx context.Context, q *sqlitegen.Queries, appID int64, kind string) (Versions, error) {
	result := Versions{Kind: kind, Items: []Snapshot{}}
	rows, err := q.ListSnapshots(ctx, sqlitegen.ListSnapshotsParams{ApplicationID: appID, Kind: kind})
	if err != nil {
		return result, err
	}
	if len(rows) == 0 {
		return result, nil
	}
	setting, err := q.GetSetting(ctx, selectionKey(appID, kind))
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return result, err
	}
	selected, _ := strconv.ParseInt(setting, 10, 64)
	id := rows[len(rows)-1].ID
	for i := len(rows) - 1; i >= 0; i-- {
		row := rows[i]
		result.Items = append(result.Items, snapshotView(row))
		if row.ID == selected {
			id = selected
		}
	}
	result.Selected = &id
	return result, nil
}

// SelectSnapshot 用 0 恢复自动跟随最新版。
func (s *Service) SelectSnapshot(ctx context.Context, appID int64, kind string, id int64) error {
	if !snapshotKind(kind) || id < 0 {
		return errors.New("快照选择无效")
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		if _, err := q.ApplicationGet(ctx, appID); err != nil {
			return nil, err
		}
		if id > 0 {
			row, err := q.ApplicationSnapshot(ctx, sqlitegen.ApplicationSnapshotParams{ApplicationID: appID, ID: id})
			if err != nil {
				return nil, err
			}
			if row.Kind != kind {
				return nil, errors.New("快照类型与选择不一致")
			}
		}
		if err := putSetting(ctx, q, selectionKey(appID, kind), strconv.FormatInt(id, 10), s.deps.Now().UnixMilli()); err != nil {
			return nil, err
		}
		return []store.Change{{Table: "settings"}, {Table: "applications", ID: appID}}, nil
	})
}

// SnapshotBytes 用于本机预览和生成备面材料。发给模型时只请求 redacted_text。
func (s *Service) SnapshotBytes(ctx context.Context, appID, id int64, part string) ([]byte, error) {
	var row sqlitegen.Snapshot
	if err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		row, err = sqlitegen.New(tx).ApplicationSnapshot(ctx, sqlitegen.ApplicationSnapshotParams{ApplicationID: appID, ID: id})
		return err
	}); err != nil {
		return nil, err
	}
	var relative string
	switch part {
	case "body":
		relative = row.Path
	case "redacted_text":
		relative = row.TextPath.String
	case "typst_source":
		relative = row.SourcePath.String
	default:
		return nil, errors.New("快照文件类型无效")
	}
	if relative == "" {
		return nil, sql.ErrNoRows
	}
	name := filepath.Base(relative)
	if len(name) != 64 || strings.ContainsFunc(name, func(r rune) bool {
		return !(r >= '0' && r <= '9' || r >= 'a' && r <= 'f')
	}) || relative != filepath.Join("snapshots", name) {
		return nil, errors.New("快照路径无效")
	}
	root, err := os.OpenRoot(s.deps.DB.Layout.Snapshots)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	return root.ReadFile(name)
}
