package profile

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type Attachment struct {
	ID        int64  `json:"id"`
	Kind      string `json:"kind"`
	Title     string `json:"title"`
	SHA256    string `json:"sha256"`
	Size      int64  `json:"size"`
	CreatedAt int64  `json:"created_at"`
}

func attachmentView(row sqlitegen.Attachment) Attachment {
	return Attachment{ID: row.ID, Kind: row.Kind, Title: row.Title, SHA256: row.Sha256, Size: row.Size, CreatedAt: row.CreatedAt}
}

var (
	errAttachmentDir  = errors.New("无法打开附件目录")
	errAttachmentFile = errors.New("附件文件不存在或路径无效")
	errAttachmentCopy = errors.New("无法保存附件文件")
)

func (s *Service) ImportAttachment(ctx context.Context, path, kind, title string) (Attachment, error) {
	if !slices.Contains(AttachmentKinds, kind) {
		return Attachment{}, errors.New("附件类型无效")
	}
	filename := attachmentFilename(filepath.Base(path), "")
	title = strings.TrimSpace(title)
	if title == "" {
		title = filename
	}
	root, err := os.OpenRoot(s.db.Layout.Attachments)
	if err != nil {
		return Attachment{}, errAttachmentDir
	}
	defer root.Close()

	stage, hash, size, err := stageAttachment(ctx, root, path)
	if err != nil {
		return Attachment{}, err
	}
	defer root.Remove(stage)

	var row sqlitegen.Attachment
	var installed string
	err = s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		existing, err := q.ProfileAttachmentByHash(ctx, hash)
		if err == nil {
			row = existing
			rel, err := s.localAttachmentPath(row.Path)
			if err != nil {
				return nil, err
			}
			_, err = regularAttachment(root, rel)
			if errors.Is(err, fs.ErrNotExist) {
				// 重试可用相同内容恢复缺失的副本。
				if _, err := installAttachment(ctx, root, stage, rel, hash); err != nil {
					return nil, err
				}
				return []store.Change{{Table: "attachments", ID: row.ID}}, nil
			}
			if err != nil {
				return nil, errAttachmentFile
			}
			return nil, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		rel := filepath.Join(hash, filename)
		created, err := installAttachment(ctx, root, stage, rel, hash)
		if err != nil {
			return nil, err
		}
		if created {
			installed = rel
		}
		row, err = q.ProfileInsertAttachment(ctx, sqlitegen.ProfileInsertAttachmentParams{
			Kind: kind, Title: title, Path: rel, Sha256: hash, Size: size, CreatedAt: s.now().UnixMilli(),
		})
		return []store.Change{{Table: "attachments", ID: row.ID}}, err
	})
	if err != nil {
		if installed != "" {
			_ = s.removeUnusedAttachment(context.WithoutCancel(ctx), root, installed)
		}
		return Attachment{}, err
	}
	return attachmentView(row), nil
}

func stageAttachment(ctx context.Context, root *os.Root, source string) (string, string, int64, error) {
	info, err := os.Stat(source)
	if err != nil || !info.Mode().IsRegular() {
		return "", "", 0, errors.New("请选择普通附件文件")
	}
	input, err := os.Open(source)
	if err != nil {
		return "", "", 0, errors.New("无法读取所选附件")
	}
	defer input.Close()
	info, err = input.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return "", "", 0, errors.New("请选择普通附件文件")
	}
	staged, err := os.CreateTemp(root.Name(), ".import-")
	if err != nil {
		return "", "", 0, errAttachmentCopy
	}
	name := filepath.Base(staged.Name())
	hasher := sha256.New()
	size, err := io.Copy(io.MultiWriter(staged, hasher), attachmentReader{ctx: ctx, reader: input})
	if err == nil {
		err = staged.Sync()
	}
	if err = errors.Join(err, staged.Close()); err != nil {
		_ = root.Remove(name)
		if ctx.Err() != nil {
			return "", "", 0, ctx.Err()
		}
		return "", "", 0, errAttachmentCopy
	}
	return name, hex.EncodeToString(hasher.Sum(nil)), size, nil
}

type attachmentReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r attachmentReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.reader.Read(p)
}

func installAttachment(ctx context.Context, root *os.Root, stage, path, hash string) (bool, error) {
	if dir := filepath.Dir(path); dir != "." {
		if err := root.MkdirAll(dir, 0700); err != nil {
			return false, errAttachmentCopy
		}
	}
	if err := root.Link(stage, path); err == nil {
		return true, nil
	} else if !errors.Is(err, fs.ErrExist) {
		return false, errAttachmentCopy
	}
	// 数据库提交前进程中断时，原副本可能已经存在。
	if _, err := regularAttachment(root, path); err != nil {
		return false, errAttachmentCopy
	}
	file, err := root.Open(path)
	if err != nil {
		return false, errAttachmentCopy
	}
	defer file.Close()
	hasher := sha256.New()
	if _, err := io.Copy(hasher, attachmentReader{ctx: ctx, reader: file}); err != nil ||
		hex.EncodeToString(hasher.Sum(nil)) != hash {
		return false, errors.New("附件目录中已有同名文件，请检查本机附件")
	}
	return false, nil
}

func attachmentFilename(name, extension string) string {
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || strings.ContainsRune("/\\:", r) {
			return -1
		}
		return r
	}, name)
	name = strings.TrimSpace(name)
	if extension == "" {
		extension = fileExtension(name)
	}
	if extension != "" && strings.EqualFold(fileExtension(name), extension) {
		name = name[:len(name)-len(fileExtension(name))]
	}
	name = strings.Trim(name, " .")
	if name == "" || !filepath.IsLocal(name) {
		name = "附件"
	}
	extension = trimFilename(extension, 40, 100)
	return trimFilename(name, 100-utf8.RuneCountInString(extension), 240-len(extension)) + extension
}

func fileExtension(name string) string {
	extension := filepath.Ext(name)
	if extension == name || extension == "." {
		return ""
	}
	return extension
}

func trimFilename(name string, runes, bytes int) string {
	for end, r := range name {
		if runes == 0 || end+utf8.RuneLen(r) > bytes {
			return name[:end]
		}
		runes--
	}
	return name
}

func (s *Service) localAttachmentPath(path string) (string, error) {
	base := s.db.Layout.Attachments
	if filepath.IsAbs(path) {
		var err error
		path, err = filepath.Rel(base, path)
		if err != nil {
			return "", errAttachmentFile
		}
	} else {
		path = strings.TrimPrefix(path, filepath.Base(base)+string(filepath.Separator))
	}
	if !filepath.IsLocal(path) || filepath.Clean(path) == "." {
		return "", errAttachmentFile
	}
	return filepath.Clean(path), nil
}

func regularAttachment(root *os.Root, path string) (fs.FileInfo, error) {
	info, err := root.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errAttachmentFile
	}
	return info, nil
}

func (s *Service) Attachments(ctx context.Context, kind string) ([]Attachment, error) {
	if kind != "" && !slices.Contains(AttachmentKinds, kind) {
		return nil, errors.New("附件类型无效")
	}
	var attachments []Attachment
	err := s.read(ctx, func(q *sqlitegen.Queries) error {
		rows, err := q.ProfileAttachments(ctx, kind)
		if err != nil {
			return err
		}
		attachments = make([]Attachment, 0, len(rows))
		for _, row := range rows {
			attachments = append(attachments, attachmentView(row))
		}
		return nil
	})
	return attachments, err
}

func (s *Service) AttachmentPath(ctx context.Context, id int64) (string, error) {
	root, err := os.OpenRoot(s.db.Layout.Attachments)
	if err != nil {
		return "", errAttachmentDir
	}
	defer root.Close()
	var path string
	err = s.read(ctx, func(q *sqlitegen.Queries) error {
		row, err := q.ProfileAttachment(ctx, id)
		if err != nil {
			return err
		}
		rel, err := s.localAttachmentPath(row.Path)
		if err != nil {
			return err
		}
		if _, err := regularAttachment(root, rel); err != nil {
			return errAttachmentFile
		}
		path = filepath.Join(s.db.Layout.Attachments, rel)
		return nil
	})
	return path, err
}

// AttachmentPreview 是附件右侧预览的内容（12-01 加）。Kind 为空表示这种文件不预览，界面照旧显示「打开」。
type AttachmentPreview struct {
	Kind string `json:"kind,omitempty"` // pdf、image
	Mime string `json:"mime,omitempty"`
	Data []byte `json:"data,omitempty"`
}

// maxPreviewSize 以内的 PDF、图片才读给页面；更大的照旧用「打开」
const maxPreviewSize = 20 << 20

var previewTypes = map[string]AttachmentPreview{
	".pdf":  {Kind: "pdf", Mime: "application/pdf"},
	".png":  {Kind: "image", Mime: "image/png"},
	".jpg":  {Kind: "image", Mime: "image/jpeg"},
	".jpeg": {Kind: "image", Mime: "image/jpeg"},
	".heic": {Kind: "image", Mime: "image/heic"},
}

// AttachmentPreview 读出能在右侧预览的附件：PDF 和常见图片、20 MB 以内。和 AttachmentPath 一样只读附件库里的普通文件；
// 内容只给本机页面，不经过模型。
func (s *Service) AttachmentPreview(ctx context.Context, id int64) (AttachmentPreview, error) {
	root, err := os.OpenRoot(s.db.Layout.Attachments)
	if err != nil {
		return AttachmentPreview{}, errAttachmentDir
	}
	defer root.Close()
	var rel string
	err = s.read(ctx, func(q *sqlitegen.Queries) error {
		row, err := q.ProfileAttachment(ctx, id)
		if err != nil {
			return err
		}
		rel, err = s.localAttachmentPath(row.Path)
		return err
	})
	if err != nil {
		return AttachmentPreview{}, err
	}
	preview, ok := previewTypes[strings.ToLower(filepath.Ext(rel))]
	if !ok {
		return AttachmentPreview{}, nil
	}
	info, err := regularAttachment(root, rel)
	if err != nil {
		return AttachmentPreview{}, errAttachmentFile
	}
	if info.Size() > maxPreviewSize {
		return AttachmentPreview{}, nil
	}
	preview.Data, err = root.ReadFile(rel)
	if err != nil {
		return AttachmentPreview{}, errAttachmentFile
	}
	if preview.Kind == "pdf" && !strings.HasPrefix(string(preview.Data[:min(len(preview.Data), 5)]), "%PDF-") {
		return AttachmentPreview{}, nil
	}
	return preview, nil
}

func (s *Service) RenameAttachment(ctx context.Context, id int64, title string) error {
	title = strings.TrimSpace(title)
	if title == "" {
		return errors.New("附件名称不能为空")
	}
	root, err := os.OpenRoot(s.db.Layout.Attachments)
	if err != nil {
		return errAttachmentDir
	}
	defer root.Close()

	var from, to string
	var linked, alias bool
	err = s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		row, err := q.ProfileAttachment(ctx, id)
		if err != nil {
			return nil, err
		}
		from, err = s.localAttachmentPath(row.Path)
		if err != nil {
			return nil, err
		}
		extension := fileExtension(filepath.Base(from))
		if extension == "" {
			extension = fileExtension(filepath.Base(row.Title))
		}
		to = filepath.Join(filepath.Dir(from), attachmentFilename(title, extension))
		if from != to {
			linked, alias, err = renameAttachmentFile(root, from, to)
			if err != nil {
				return nil, err
			}
		}
		_, err = q.ProfileRenameAttachment(ctx, sqlitegen.ProfileRenameAttachmentParams{ID: id, Title: title, Path: to})
		return []store.Change{{Table: "attachments", ID: id}}, err
	})
	if err != nil {
		switch {
		case linked:
			_ = s.removeUnusedAttachment(context.WithoutCancel(ctx), root, to)
		case alias:
			// 大小写变更原地更新同一目录项，数据库回滚时还原旧名称。
			_ = root.Rename(to, from)
		}
		return err
	}
	if from != to && !alias {
		return s.removeUnusedAttachment(context.WithoutCancel(ctx), root, from)
	}
	return nil
}

func renameAttachmentFile(root *os.Root, from, to string) (linked, alias bool, err error) {
	original, err := regularAttachment(root, from)
	if err != nil {
		return false, false, errAttachmentFile
	}
	if err := root.Link(from, to); err == nil {
		// 保留原目录项，直到数据库已提交新路径。
		return true, false, nil
	} else if !errors.Is(err, fs.ErrExist) {
		return false, false, errAttachmentCopy
	}
	current, err := regularAttachment(root, to)
	if err != nil || !os.SameFile(original, current) {
		return false, false, errors.New("附件文件名已存在")
	}
	distinct, err := distinctAttachmentNames(root, from, to)
	if err != nil {
		return false, false, errAttachmentCopy
	}
	if distinct {
		return false, false, nil
	}
	if err := root.Rename(from, to); err != nil {
		return false, false, errAttachmentCopy
	}
	return false, true, nil
}

func (s *Service) DeleteAttachment(ctx context.Context, id int64) error {
	root, err := os.OpenRoot(s.db.Layout.Attachments)
	if err != nil {
		return errAttachmentDir
	}
	defer root.Close()
	var path string
	err = s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		row, err := q.ProfileAttachment(ctx, id)
		if err != nil {
			return nil, err
		}
		path, _ = s.localAttachmentPath(row.Path)
		importIDs, err := q.ProfileDetachImport(ctx, sqlitegen.ProfileDetachImportParams{
			AttachmentID: sql.NullInt64{Int64: id, Valid: true}, UpdatedAt: s.now().UnixMilli(),
		})
		if err != nil {
			return nil, err
		}
		sourceIDs, err := q.ProfileDeleteAttachmentSources(ctx, optional(strconv.FormatInt(id, 10)))
		if err != nil {
			return nil, err
		}
		if err := q.ProfileDeleteAttachment(ctx, id); err != nil {
			return nil, err
		}
		changes := []store.Change{{Table: "attachments", ID: id}}
		for _, importID := range importIDs {
			changes = append(changes, store.Change{Table: "imports", ID: importID})
		}
		for _, sourceID := range sourceIDs {
			changes = append(changes, store.Change{Table: "claim_sources", ID: sourceID})
		}
		return changes, nil
	})
	if err != nil || path == "" {
		return err
	}
	return s.removeUnusedAttachment(context.WithoutCancel(ctx), root, path)
}

func (s *Service) removeUnusedAttachment(ctx context.Context, root *os.Root, path string) error {
	// 重新占用写连接检查引用，避免两个并行导入或删除互相删文件。
	return s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		paths, err := q.ProfileAttachmentPaths(ctx)
		if err != nil {
			return nil, err
		}
		for _, stored := range paths {
			rel, err := s.localAttachmentPath(stored)
			if err != nil {
				continue
			}
			if rel == path {
				return nil, nil
			}
			if strings.EqualFold(rel, path) && sameAttachmentFile(root, rel, path) {
				distinct, err := distinctAttachmentNames(root, rel, path)
				if err != nil || !distinct {
					return nil, nil
				}
			}
		}
		if err := root.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return nil, errors.New("附件记录已更新，但无法移除原文件")
		}
		if dir := filepath.Dir(path); len(dir) == sha256.Size*2 {
			_ = root.Remove(dir)
		}
		return nil, nil
	})
}

func sameAttachmentFile(root *os.Root, left, right string) bool {
	first, firstErr := regularAttachment(root, left)
	second, secondErr := regularAttachment(root, right)
	return firstErr == nil && secondErr == nil && os.SameFile(first, second)
}

func distinctAttachmentNames(root *os.Root, from, to string) (bool, error) {
	entries, err := fs.ReadDir(root.FS(), filepath.ToSlash(filepath.Dir(to)))
	if err != nil {
		return false, err
	}
	have := 0
	for _, entry := range entries {
		if entry.Name() == filepath.Base(from) || entry.Name() == filepath.Base(to) {
			have++
		}
	}
	return have == 2, nil
}
