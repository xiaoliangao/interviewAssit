package store

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"

	"cv/internal/ipc"
)

type Layout struct {
	Root        string
	Database    string
	Secrets     string
	Snapshots   string
	Transcripts string
	Attachments string
	Imports     string
	Cache       string
	Evals       string // 「加入评测集」存的样例：evals/<任务>/<编号>.json，已脱敏
	Logs        string
	Socket      string
	Backups     string
}

func PrepareLayout(dataDir string) (Layout, error) {
	if dataDir == "" {
		return Layout{}, errors.New("缺少应用数据目录")
	}
	root, err := filepath.Abs(dataDir)
	if err != nil {
		return Layout{}, err
	}
	layout := Layout{
		Root: root, Database: filepath.Join(root, "app.db"), Secrets: filepath.Join(root, "secrets.json"),
		Snapshots: filepath.Join(root, "snapshots"), Transcripts: filepath.Join(root, "transcripts"),
		Attachments: filepath.Join(root, "attachments"), Imports: filepath.Join(root, "imports"),
		Cache: filepath.Join(root, "cache"), Evals: filepath.Join(root, "evals"), Logs: filepath.Join(root, "logs"),
		Socket: ipc.SocketPath(root), Backups: filepath.Join(root, "backups"),
	}
	if err := os.MkdirAll(root, 0700); err != nil {
		return Layout{}, err
	}
	for _, dir := range []string{root, layout.Snapshots, layout.Transcripts, layout.Attachments, layout.Imports, layout.Cache, layout.Evals, layout.Logs} {
		if err := privateDirectory(dir); err != nil {
			return Layout{}, err
		}
	}
	return layout, nil
}

func privateDirectory(dir string) error {
	if err := os.Mkdir(dir, 0700); err != nil && !errors.Is(err, fs.ErrExist) {
		return err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return &os.PathError{Op: "检查数据目录", Path: dir, Err: fs.ErrInvalid}
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0700 {
		return os.Chmod(dir, 0700)
	}
	return nil
}

// SaveImport 复制一批不可信文件到新目录，然后一次性发布只读的导入结果。
func (layout Layout) SaveImport(ctx context.Context, files fs.FS) (string, error) {
	stage, err := os.MkdirTemp(layout.Imports, ".import-")
	if err != nil {
		return "", err
	}
	defer func() {
		if stage != "" {
			_ = filepath.WalkDir(stage, func(path string, entry fs.DirEntry, err error) error {
				if err == nil && entry.IsDir() {
					return os.Chmod(path, 0700)
				}
				return err
			})
			_ = os.RemoveAll(stage)
		}
	}()
	var dirs []string
	err = fs.WalkDir(files, ".", func(name string, entry fs.DirEntry, err error) error {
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
		target := filepath.Join(stage, local)
		if entry.IsDir() {
			dirs = append(dirs, target)
			if name != "." {
				return os.Mkdir(target, 0700)
			}
			return nil
		}
		if !entry.Type().IsRegular() {
			return errors.New("导入文件必须是普通文件")
		}
		return copyFile(files, name, target, 0400)
	})
	if err != nil {
		return "", err
	}
	for i := len(dirs) - 1; i >= 0; i-- {
		if err := os.Chmod(dirs[i], 0500); err != nil {
			return "", err
		}
	}
	dest := filepath.Join(layout.Imports, filepath.Base(stage)[1:])
	if err := os.Rename(stage, dest); err != nil {
		return "", err
	}
	stage = ""
	return dest, nil
}

func copyFile(source fs.FS, name, dest string, mode fs.FileMode) error {
	in, err := source.Open(name)
	if err != nil {
		return err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("只能复制普通文件")
	}
	out, err := os.OpenFile(dest, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode|0200)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, in)
	if copyErr != nil {
		return errors.Join(copyErr, out.Close())
	}
	if err := out.Chmod(mode); err != nil {
		return errors.Join(err, out.Close())
	}
	return errors.Join(out.Sync(), out.Close())
}
