package ipc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func SocketPath(dataDir string) string { return filepath.Join(dataDir, ".ipc", socketName) }

func checkSocketPath(path string) error {
	if len(path) >= len(syscall.RawSockaddrUnix{}.Path) {
		return errors.New("本机通道路径超过 107 个 UTF-8 字节，请在 App 和命令行使用相同且更短的 CV_DATA_DIR")
	}
	return nil
}

func prepareChannel(path string, _ os.FileInfo) (func(), error) {
	dir := filepath.Dir(path)
	if err := privateChannelDir(dir); err != nil {
		return nil, err
	}
	release, err := lockFile(filepath.Join(dir, "listen.lock"))
	if errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
		return nil, errors.New("App 的本机通道已启动")
	}
	return release, err
}

func protectSocket(string) error { return nil } // 由已保护的父目录继承。

func privateChannelDir(dir string) error {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return errors.New("本机通道需要普通目录")
	}
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return err
	}
	sid := user.User.Sid
	current, err := windows.GetNamedSecurityInfo(dir, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return err
	}
	if isPrivateChannelDir(current, sid) {
		return nil
	}
	sd, err := windows.SecurityDescriptorFromString("D:P(A;OICI;FA;;;" + sid.String() + ")")
	if err != nil {
		return err
	}
	acl, _, err := sd.DACL()
	if err != nil {
		return err
	}
	return windows.SetNamedSecurityInfo(dir, windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, acl, nil)
}

func isPrivateChannelDir(sd *windows.SECURITY_DESCRIPTOR, sid *windows.SID) bool {
	control, _, err := sd.Control()
	if err != nil || control&windows.SE_DACL_PROTECTED == 0 {
		return false
	}
	acl, _, err := sd.DACL()
	if err != nil || acl == nil || acl.AceCount != 1 {
		return false
	}
	var ace *windows.ACCESS_ALLOWED_ACE
	if err := windows.GetAce(acl, 0, &ace); err != nil {
		return false
	}
	const inherit = windows.OBJECT_INHERIT_ACE | windows.CONTAINER_INHERIT_ACE
	const fileAllAccess = windows.STANDARD_RIGHTS_REQUIRED | windows.SYNCHRONIZE | 0x1ff
	return ace.Header.AceType == windows.ACCESS_ALLOWED_ACE_TYPE && ace.Header.AceFlags == inherit &&
		ace.Mask == fileAllAccess && sid.Equals((*windows.SID)(unsafe.Pointer(&ace.SidStart)))
}

func lockFile(path string) (func(), error) {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	var offset windows.Overlapped
	err = windows.LockFileEx(windows.Handle(file.Fd()),
		windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &offset)
	if err != nil {
		file.Close()
		return nil, err
	}
	return func() { _ = file.Close() }, nil
}

func missingSocket(err error) bool {
	return errors.Is(err, os.ErrNotExist) || errors.Is(err, windows.WSAECONNREFUSED)
}

func CallFromCLI(ctx context.Context, dataDir, method string, params json.RawMessage) (json.RawMessage, error) {
	result, err := CallWithParams(ctx, dataDir, method, params)
	if !errors.Is(err, ErrNotRunning) {
		return result, err
	}
	path, err := channelPath(dataDir)
	if err != nil {
		return nil, err
	}
	dir := filepath.Dir(path)
	if err := privateChannelDir(dir); err != nil {
		return nil, err
	}
	// 同一数据目录只有一个命令行负责启动，其他命令等通道就绪。等启动最多 20 秒；调用本身按 CallWithParams 的时限，
	// 不受这 20 秒限制（12-01 改：工具调用要等模型或内置浏览器）。
	wait, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	ticker := time.NewTicker(150 * time.Millisecond)
	defer ticker.Stop()
	for {
		release, err := lockFile(filepath.Join(dir, "launch.lock"))
		if err == nil {
			defer release()
			result, err := CallWithParams(ctx, dataDir, method, params)
			if !errors.Is(err, ErrNotRunning) {
				return result, err
			}
			if err := launchApp(filepath.Dir(dir)); err != nil {
				return nil, err
			}
			break
		}
		if !errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
			return nil, err
		}
		select {
		case <-wait.Done():
			return nil, fmt.Errorf("等待 App 启动：%w", wait.Err())
		case <-ticker.C:
		}
	}
	for {
		result, err := CallWithParams(ctx, dataDir, method, params)
		if !errors.Is(err, ErrNotRunning) {
			return result, err
		}
		select {
		case <-wait.Done():
			return nil, fmt.Errorf("等待 App 本机通道就绪：%w", wait.Err())
		case <-ticker.C:
		}
	}
}

func launchApp(dataDir string) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	candidates := []string{filepath.Join(filepath.Dir(self), "CV.exe")}
	if local := os.Getenv("LOCALAPPDATA"); filepath.IsAbs(local) {
		candidates = append(candidates, filepath.Join(local, "Programs", "CV", "CV.exe"))
	}
	for _, app := range candidates {
		info, err := os.Stat(app)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			continue
		}
		cmd := exec.Command(app)
		cmd.Dir = filepath.Dir(app)
		cmd.Env = append(os.Environ(), "CV_DATA_DIR="+dataDir)
		if err := cmd.Start(); err != nil {
			return fmt.Errorf("启动 CV.exe：%w", err)
		}
		return cmd.Process.Release()
	}
	return fmt.Errorf("%w，请把 cv-cli.exe 和 CV.exe 放在同一目录，或先安装 App", ErrNotRunning)
}
