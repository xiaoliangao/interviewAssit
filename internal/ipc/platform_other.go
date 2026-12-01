//go:build !windows

package ipc

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"syscall"
)

func SocketPath(dataDir string) string { return filepath.Join(dataDir, socketName) }

func checkSocketPath(string) error { return nil }

func prepareChannel(_ string, info os.FileInfo) (func(), error) {
	if info.Mode().Perm() != 0700 {
		return nil, errors.New("本机通道需要权限 0700 的应用数据目录")
	}
	return func() {}, nil
}

func protectSocket(path string) error { return os.Chmod(path, 0600) }

func missingSocket(err error) bool {
	return errors.Is(err, os.ErrNotExist) || errors.Is(err, syscall.ECONNREFUSED)
}

func CallFromCLI(ctx context.Context, dataDir, method string, params json.RawMessage) (json.RawMessage, error) {
	return CallWithParams(ctx, dataDir, method, params)
}
