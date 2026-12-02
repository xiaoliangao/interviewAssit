package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const backupTimeFormat = "20060102T150405.000000000Z"

func (db *DB) Backup(ctx context.Context, at time.Time) (string, error) {
	db.backupMu.Lock()
	defer db.backupMu.Unlock()

	dir, err := db.backupDir(ctx)
	if err != nil {
		return "", err
	}

	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	dir, err = filepath.EvalSymlinks(dir)
	if err != nil {
		return "", err
	}
	included := []string{db.Layout.Snapshots, db.Layout.Transcripts, db.Layout.Attachments}
	for _, src := range included {
		canonical, err := filepath.EvalSymlinks(src)
		if err != nil {
			return "", err
		}
		rel, err := filepath.Rel(canonical, dir)
		if err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return "", errors.New("备份目录不能位于待备份的目录内")
		}
	}

	dest := filepath.Join(dir, "cv-daily-"+at.UTC().Format(backupTimeFormat))
	if info, err := os.Lstat(dest); err == nil {
		if !info.IsDir() {
			return "", errors.New("备份位置已被占用")
		}
		if err := retainBackups(dir, "cv-daily-", 14); err != nil {
			return dest, err
		}
		return dest, nil
	} else if !errors.Is(err, fs.ErrNotExist) {
		return "", err
	}
	stage, err := backupStage(dir, db.stagePrefix())
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(stage)
	if err := vacuumInto(ctx, db.writer, filepath.Join(stage, "app.db")); err != nil {
		return "", err
	}
	for _, src := range included {
		if err := copyBackupTree(ctx, src, filepath.Join(stage, filepath.Base(src))); err != nil {
			return "", err
		}
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if err := os.Rename(stage, dest); err != nil {
		return "", err
	}
	return dest, retainBackups(dir, "cv-daily-", 14)
}

func migrationBackup(ctx context.Context, writer *sql.DB, layout Layout, at time.Time) error {
	dir := filepath.Join(layout.Backups, "migrations")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	stage, err := backupStage(dir, ".migration-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	if err := vacuumInto(ctx, writer, filepath.Join(stage, "app.db")); err != nil {
		return err
	}
	if err := os.Rename(stage, filepath.Join(dir, "migration-"+at.UTC().Format(backupTimeFormat))); err != nil {
		return err
	}
	return retainBackups(dir, "migration-", 10)
}

func backupStage(dir, prefix string) (string, error) {
	if err := cleanStages(dir, prefix); err != nil {
		return "", err
	}
	return os.MkdirTemp(dir, prefix)
}

// 自选的备份目录可能被多个隔离数据目录共用，只清理本库留下的暂存目录。
func (db *DB) stagePrefix() string {
	hash := sha256.Sum256([]byte(db.Layout.Root))
	return fmt.Sprintf(".cv-daily-work-%x-", hash[:12])
}
func (db *DB) cleanBackupStage(ctx context.Context) {
	dir, err := db.backupDir(ctx)
	if err == nil {
		// 外置盘可能不在线，下一次备份还会重试。
		_ = cleanStages(dir, db.stagePrefix())
	}
}

func cleanStages(dir, prefix string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.IsDir() && strings.HasPrefix(entry.Name(), prefix) {
			if err := os.RemoveAll(filepath.Join(dir, entry.Name())); err != nil {
				return err
			}
		}
	}
	return nil
}

func vacuumInto(ctx context.Context, writer *sql.DB, path string) error {
	if _, err := writer.ExecContext(ctx, "VACUUM INTO ?", path); err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	if err := f.Chmod(0600); err != nil {
		return errors.Join(err, f.Close())
	}
	return errors.Join(f.Sync(), f.Close())
}

func copyBackupTree(ctx context.Context, source, dest string) error {
	root, err := os.OpenRoot(source)
	if err != nil {
		return err
	}
	defer root.Close()
	files := root.FS()
	return fs.WalkDir(files, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		local, err := filepath.Localize(name)
		if err != nil {
			return err
		}
		if filepath.Base(source) == "snapshots" && !entry.IsDir() && strings.HasPrefix(name, snapshotStagePrefix) {
			return nil
		}
		target := filepath.Join(dest, local)
		if entry.IsDir() {
			return os.Mkdir(target, 0700)
		}
		if !entry.Type().IsRegular() {
			return fmt.Errorf("备份目录含非普通文件：%s", name)
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		return copyFile(files, name, target, info.Mode().Perm()&0600)
	})
}

func retainBackups(dir, prefix string, count int) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	var backups []string
	for _, entry := range entries {
		stamp, ok := strings.CutPrefix(entry.Name(), prefix)
		if entry.IsDir() && ok {
			if _, err := time.Parse(backupTimeFormat, stamp); err == nil {
				backups = append(backups, entry.Name())
			}
		}
	}
	sort.Strings(backups)
	for _, name := range backups[:max(0, len(backups)-count)] {
		if err := os.RemoveAll(filepath.Join(dir, name)); err != nil {
			return err
		}
	}
	return nil
}

func (db *DB) backupDir(ctx context.Context) (string, error) {
	dir := db.Layout.Backups
	setting, err := db.GetSetting(ctx, "backup_dir")
	switch {
	case errors.Is(err, sql.ErrNoRows):
	case err != nil:
		return "", err
	default:
		var configured string
		if err := json.Unmarshal(setting, &configured); err != nil {
			return "", errors.New("backup_dir 必须是路径字符串")
		}
		if configured != "" {
			if !filepath.IsAbs(configured) {
				return "", errors.New("backup_dir 必须是绝对路径")
			}
			dir = configured
		}
	}

	return dir, nil
}
