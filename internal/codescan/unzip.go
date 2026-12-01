package codescan

import (
	"archive/zip"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
)

func Unzip(src, dest string, limits Limits) (result Unpacked, err error) {
	if limits.MaxBytes == 0 {
		limits.MaxBytes = DefaultLimits.MaxBytes
	}
	if limits.MaxFiles == 0 {
		limits.MaxFiles = DefaultLimits.MaxFiles
	}
	if limits.MaxBytes < 0 || limits.MaxFiles < 0 {
		return Unpacked{}, errors.New("解压上限不能为负数。")
	}
	if err := os.Mkdir(dest, 0o700); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return Unpacked{}, errors.New("解压目录已存在。")
		}
		return Unpacked{}, fmt.Errorf("无法新建解压目录：%w", err)
	}
	defer func() {
		if err != nil {
			if cleanupErr := os.RemoveAll(dest); cleanupErr != nil {
				err = errors.Join(err, fmt.Errorf("无法清理解压目录：%w", cleanupErr))
			}
		}
	}()
	if err := os.Chmod(dest, 0o700); err != nil {
		return Unpacked{}, fmt.Errorf("无法设置解压目录权限：%w", err)
	}
	root, err := os.OpenRoot(dest)
	if err != nil {
		return Unpacked{}, fmt.Errorf("无法打开解压目录：%w", err)
	}
	defer root.Close()

	archive, err := zip.OpenReader(src)
	if archive != nil {
		defer archive.Close()
	}
	if errors.Is(err, zip.ErrInsecurePath) {
		return Unpacked{}, errors.New("压缩包包含不安全的路径。")
	}
	if err != nil {
		return Unpacked{}, fmt.Errorf("无法打开 ZIP 压缩包：%w", err)
	}

	unpacked := Unpacked{Dir: dest}
	directories := map[string]bool{".": true}
	var firstDir string
	singleRoot := true
	for _, entry := range archive.File {
		name, err := zipEntryPath(entry.Name)
		if err != nil {
			return Unpacked{}, err
		}
		entryType := entry.Mode().Type()
		if entryType != 0 && entryType != fs.ModeDir {
			return Unpacked{}, errors.New("压缩包包含符号链接或其他非普通文件。")
		}
		isDir := entryType == fs.ModeDir
		if name == "." {
			if isDir {
				continue
			}
			return Unpacked{}, errors.New("压缩包包含不安全的路径。")
		}
		top, _, nested := strings.Cut(name, "/")
		if firstDir == "" {
			firstDir = top
		}
		if top != firstDir || (!nested && !isDir) {
			singleRoot = false
		}

		if isDir {
			if err := makeZipDir(root, directories, name); err != nil {
				return Unpacked{}, err
			}
			continue
		}
		if unpacked.Files >= limits.MaxFiles {
			return Unpacked{}, fmt.Errorf("压缩包的文件数超过 %d 个。", limits.MaxFiles)
		}
		if err := makeZipDir(root, directories, path.Dir(name)); err != nil {
			return Unpacked{}, err
		}
		n, err := writeZipFile(root, name, entry, limits.MaxBytes-unpacked.Bytes)
		if errors.Is(err, errZipSize) {
			return Unpacked{}, fmt.Errorf("压缩包解压后的大小超过 %d 字节。", limits.MaxBytes)
		}
		if err != nil {
			return Unpacked{}, err
		}
		unpacked.Bytes += n
		unpacked.Files++
	}
	if err := os.Chmod(dest, 0o755); err != nil {
		return Unpacked{}, fmt.Errorf("无法设置解压目录权限：%w", err)
	}
	if singleRoot {
		unpacked.Root = firstDir
	}
	return unpacked, nil
}

func zipEntryPath(name string) (string, error) {
	if name == "" || strings.HasPrefix(name, "/") || strings.ContainsAny(name, "\\:\x00") {
		return "", errors.New("压缩包包含不安全的路径。")
	}
	for part := range strings.SplitSeq(name, "/") {
		if part == ".." {
			return "", errors.New("压缩包包含不安全的路径。")
		}
	}
	return path.Clean(name), nil
}

func makeZipDir(root *os.Root, directories map[string]bool, name string) error {
	if directories[name] {
		return nil
	}
	if err := makeZipDir(root, directories, path.Dir(name)); err != nil {
		return err
	}
	local := filepath.FromSlash(name)
	if err := root.Mkdir(local, 0o755); err != nil {
		return fmt.Errorf("无法新建压缩包中的目录：%w", err)
	}
	if err := root.Chmod(local, 0o755); err != nil {
		return fmt.Errorf("无法设置压缩包中的目录权限：%w", err)
	}
	directories[name] = true
	return nil
}

var errZipSize = errors.New("解压大小超限")

func writeZipFile(root *os.Root, name string, entry *zip.File, remaining int64) (int64, error) {
	source, err := entry.Open()
	if err != nil {
		return 0, fmt.Errorf("无法读取压缩包中的文件：%w", err)
	}
	defer source.Close()
	out, err := root.OpenFile(filepath.FromSlash(name), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o444)
	if err != nil {
		return 0, fmt.Errorf("无法新建压缩包中的文件：%w", err)
	}
	defer out.Close()
	n, err := io.Copy(out, io.LimitReader(source, remaining))
	if err != nil {
		return 0, fmt.Errorf("无法解压文件：%w", err)
	}
	// 即使恰好达到上限也要读到 EOF，让 archive/zip 校验文件完整性。
	if n == remaining {
		var extra [1]byte
		read, err := io.ReadFull(source, extra[:])
		if read > 0 {
			return 0, errZipSize
		}
		if err != io.EOF {
			return 0, fmt.Errorf("无法校验压缩包中的文件：%w", err)
		}
	}
	if err := out.Chmod(0o444); err != nil {
		return 0, fmt.Errorf("无法设置解压文件权限：%w", err)
	}
	if err := out.Close(); err != nil {
		return 0, fmt.Errorf("无法关闭解压文件：%w", err)
	}
	return n, nil
}
