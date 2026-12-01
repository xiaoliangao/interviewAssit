package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unsafe"

	"github.com/egoist/mygo"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const webViewDownload = "https://developer.microsoft.com/microsoft-edge/webview2/#download"

// checkWebView2 必须在创建网页前调用，返回错误时启动方应退出。
func checkWebView2() error {
	if os.Getenv("MYGO_GENERATE") != "" {
		return nil
	}
	var version string
	if fixed := os.Getenv("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER"); fixed != "" {
		version = webViewFileVersion(filepath.Join(fixed, "msedgewebview2.exe"))
	} else {
		version = installedWebViewVersion()
	}
	available := version != "" && mygo.WebViewAvailable()
	if available && webViewBuild(version) >= 1185 {
		return nil
	}
	reason := "未找到可用的 Microsoft Edge WebView2 运行时。"
	if available {
		reason = "当前 Microsoft Edge WebView2 运行时版本为 " + version + "。"
	}
	message := reason + "\nCV 需要支持 WebView2 SDK 1.0.1185 或以上版本的运行时。\n请安装或更新 Evergreen 运行时，然后重新打开 CV。\n\n是否打开微软官方下载页？\n" + webViewDownload
	button, err := windows.MessageBox(0, windows.StringToUTF16Ptr(message), windows.StringToUTF16Ptr("CV · WebView2 运行时"),
		windows.MB_YESNO|windows.MB_ICONWARNING|windows.MB_SETFOREGROUND)
	if err != nil {
		return errors.Join(errors.New(reason), err)
	}
	const idYes = 6 // Win32 IDYES
	if button == idYes {
		if err := windows.ShellExecute(0, windows.StringToUTF16Ptr("open"), windows.StringToUTF16Ptr(webViewDownload),
			nil, nil, windows.SW_SHOWNORMAL); err != nil {
			return errors.Join(errors.New(reason), err)
		}
	}
	return errors.New(reason)
}

func installedWebViewVersion() string {
	// EdgeUpdate 在 32 位注册表视图中登记 Evergreen。
	const key = `SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}`
	var version string
	for _, root := range []registry.Key{registry.LOCAL_MACHINE, registry.CURRENT_USER} {
		k, err := registry.OpenKey(root, key, registry.QUERY_VALUE|registry.WOW64_32KEY)
		if err != nil {
			continue
		}
		current, _, err := k.GetStringValue("pv")
		k.Close()
		if err == nil && webViewBuild(current) > webViewBuild(version) {
			version = current
		}
	}
	return version
}

func webViewBuild(version string) int {
	parts := strings.Split(version, ".")
	if len(parts) < 3 {
		return 0
	}
	build, _ := strconv.Atoi(parts[2])
	// SDK 1.0.1185 对应 Chromium 版本的第三段 1185。
	return build
}

func webViewFileVersion(path string) string {
	var unused windows.Handle
	size, err := windows.GetFileVersionInfoSize(path, &unused)
	if err != nil || size == 0 {
		return ""
	}
	data := make([]byte, size)
	if err := windows.GetFileVersionInfo(path, 0, size, unsafe.Pointer(&data[0])); err != nil {
		return ""
	}
	var info *windows.VS_FIXEDFILEINFO
	if err := windows.VerQueryValue(unsafe.Pointer(&data[0]), `\`, unsafe.Pointer(&info), &size); err != nil ||
		info == nil || size < uint32(unsafe.Sizeof(*info)) {
		return ""
	}
	version := fmt.Sprintf("%d.%d.%d.%d", info.FileVersionMS>>16, info.FileVersionMS&0xffff,
		info.FileVersionLS>>16, info.FileVersionLS&0xffff)
	return version
}
