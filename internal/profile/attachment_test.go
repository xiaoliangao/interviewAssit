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
