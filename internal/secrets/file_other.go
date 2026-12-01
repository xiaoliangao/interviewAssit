//go:build !windows

package secrets

import (
	"errors"
	"os"
)

func readPrivate(path string) ([]byte, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("secrets.json 必须是普通文件")
	}
	if info.Mode().Perm() != 0600 {
		if err := os.Chmod(path, 0600); err != nil {
			return nil, err
		}
	}
	return os.ReadFile(path)
}

func newPrivateTemp(dir string) (*os.File, error) {
	file, err := os.CreateTemp(dir, ".secrets-")
	if err != nil {
		return nil, err
	}
	if err := file.Chmod(0600); err != nil {
		return nil, errors.Join(err, file.Close(), os.Remove(file.Name()))
	}
	return file, nil
}
