package profile

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestDeleteAttachmentDropsEvidence(t *testing.T) {
	for _, tt := range []struct {
		name       string
		sharedPath bool
	}{
		{"最后一个文件引用", false},
		{"有其他记录引用同一文件", true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ctx, s, db := profileFixture(t)
			seedClaims(t, db)
			body := []byte("压测证据样例")
			source := filepath.Join(t.TempDir(), "压测报告.pdf")
			requireOK(t, os.WriteFile(source, body, 0600))
			a, err := s.ImportAttachment(ctx, source, "evidence", "")
			requireOK(t, err)
			dup := filepath.Join(filepath.Dir(source), "副本.pdf")
			requireOK(t, os.WriteFile(dup, body, 0600))
			reused, err := s.ImportAttachment(ctx, dup, "other", "同一内容")
			requireOK(t, err)
			path, err := s.AttachmentPath(ctx, a.ID)
			requireOK(t, err)
			if reused != a || path != filepath.Join(db.Layout.Attachments, a.SHA256, "压测报告.pdf") {
				t.Fatalf("同内容记录或本机路径错误：%+v，%+v，%s", a, reused, path)
			}
			info, err := os.Stat(path)
			requireOK(t, err)
			if info.Mode().Perm() != 0600 {
				t.Fatalf("附件权限 = %o", info.Mode().Perm())
			}
			requireOK(t, s.RenameAttachment(ctx, a.ID, "归/档：压测"))
			moved, err := s.AttachmentPath(ctx, a.ID)
			requireOK(t, err)
			if filepath.Base(moved) != "归档：压测.pdf" || !errors.Is(statErr(path), os.ErrNotExist) {
				t.Fatalf("附件仍在旧路径或没有保留扩展名：%s", moved)
			}
			files, err := s.Attachments(ctx, "evidence")
			requireOK(t, err)
			if len(files) != 1 || files[0].Title != "归/档：压测" {
				t.Fatalf("附件类型过滤或标题错误：%+v", files)
			}
			requireOK(t, s.AddEvidence(ctx, 1, a.ID))
			fixtureSQL(t, db, `INSERT INTO imports (id, kind, title, attachment_id, status, created_at, updated_at)
				VALUES (1, 'resume', '示例导入', ?, 'confirmed', 0, 0)`, a.ID)
			if tt.sharedPath {
				fixtureSQL(t, db, `INSERT INTO attachments (id, kind, title, path, sha256, size, created_at)
					VALUES (99, 'other', '已有版本', ?, ?, ?, 0)`, moved, a.SHA256, len(body))
			}
			requireOK(t, s.DeleteAttachment(ctx, a.ID))
			rows, err := s.Experiences(ctx)
			requireOK(t, err)
			claim := rows[1].Claims[0]
			if claim.Backed || !claim.HasMetric || len(claim.Sources) != 1 || claim.Sources[0].Kind != FromMock {
				t.Fatalf("删除附件后出处未正确更新：%+v", claim)
			}
			files, err = s.Attachments(ctx, "evidence")
			requireOK(t, err)
			if len(files) != 0 {
				t.Fatal("删除后附件仍在列表")
			}
			if tt.sharedPath {
				requireOK(t, statErr(moved))
				requireOK(t, s.DeleteAttachment(ctx, 99))
			}
			if !errors.Is(statErr(moved), os.ErrNotExist) {
				t.Fatal("最后一个记录删除后磁盘副本仍在")
			}
		})
	}
}

func statErr(path string) error {
	_, err := os.Stat(path)
	return err
}

func TestAttachmentPathStaysInLibrary(t *testing.T) {
	ctx, s, db := profileFixture(t)
	outside := filepath.Join(t.TempDir(), "样例.pdf")
	requireOK(t, os.WriteFile(outside, []byte("样例"), 0600))
	requireOK(t, os.Symlink(filepath.Dir(outside), filepath.Join(db.Layout.Attachments, "link")))
	for _, path := range []string{
		outside,
		"../样例.pdf",
		filepath.Join("link", filepath.Base(outside)),
	} {
		t.Run(path, func(t *testing.T) {
			fixtureSQL(t, db, `INSERT OR REPLACE INTO attachments (id, kind, title, path, sha256, size, created_at)
				VALUES (1, 'resume', '样例', ?, 'fixture', 1, 0)`, path)
			if result, err := s.AttachmentPath(ctx, 1); !errors.Is(err, errAttachmentFile) || result != "" {
				t.Fatalf("返回了无效的附件路径：%q，%v", result, err)
			}
		})
	}
}

// 附件右侧预览（12-01）：PDF、图片读出内容；其他格式、超过 20 MB、扩展名是 PDF 内容不是的都不预览；附件库外的文件读不到
func TestAttachmentPreview(t *testing.T) {
	ctx, s, db := profileFixture(t)
	write := func(name string, body []byte) string {
		path := filepath.Join(db.Layout.Attachments, name)
		requireOK(t, os.WriteFile(path, body, 0600))
		return name
	}
	big := make([]byte, maxPreviewSize+1)
	copy(big, "%PDF-1.4")
	for _, tc := range []struct {
		name, path, kind string
	}{
		{"PDF", write("成绩单.pdf", []byte("%PDF-1.4 样例")), "pdf"},
		{"图片", write("证书.PNG", []byte("\x89PNG 样例")), "image"},
		{"Word 不预览", write("说明.docx", []byte("样例")), ""},
		{"假 PDF 不预览", write("假的.pdf", []byte("样例")), ""},
		{"太大不预览", write("作品集.pdf", big), ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fixtureSQL(t, db, `INSERT OR REPLACE INTO attachments (id, kind, title, path, sha256, size, created_at)
				VALUES (1, 'other', '样例', ?, 'fixture', 1, 0)`, tc.path)
			got, err := s.AttachmentPreview(ctx, 1)
			if err != nil || got.Kind != tc.kind || (tc.kind == "") != (len(got.Data) == 0) {
				t.Fatalf("预览 = %q（%d 字节），%v；期望 %q", got.Kind, len(got.Data), err, tc.kind)
			}
		})
	}
	outside := filepath.Join(t.TempDir(), "样例.pdf")
	requireOK(t, os.WriteFile(outside, []byte("%PDF-1.4"), 0600))
	fixtureSQL(t, db, `INSERT OR REPLACE INTO attachments (id, kind, title, path, sha256, size, created_at)
		VALUES (1, 'other', '样例', ?, 'fixture', 1, 0)`, outside)
	if got, err := s.AttachmentPreview(ctx, 1); err == nil || len(got.Data) > 0 {
		t.Fatalf("读到了附件库外的文件：%d 字节，%v", len(got.Data), err)
	}
}
