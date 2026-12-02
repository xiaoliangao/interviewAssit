package main

import (
	"context"
	"embed"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unsafe"

	"cv/internal/browser"
	"github.com/egoist/mygo"
	"golang.org/x/sys/windows"
)

//go:embed step1-background.html
var windowsMemoryPage embed.FS

// 仅在命令行自检时设置输出目录。
var memoryCheckDir string

var getProcessMemoryInfo = windows.NewLazySystemDLL("psapi.dll").NewProc("GetProcessMemoryInfo")

// PROCESS_MEMORY_COUNTERS 中的计数器大小跟随进程架构。
type processMemoryCounters struct {
	size, pageFaults       uint32
	peakWorkingSet         uintptr
	workingSet             uintptr
	peakPagedPool          uintptr
	pagedPool              uintptr
	peakNonPagedPool       uintptr
	nonPagedPool           uintptr
	pagefile, peakPagefile uintptr
}

func workingSet(pid uint32) (uint64, error) {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return 0, err
	}
	defer windows.CloseHandle(h)
	counter := processMemoryCounters{}
	counter.size = uint32(unsafe.Sizeof(counter))
	ok, _, err := getProcessMemoryInfo.Call(uintptr(h), uintptr(unsafe.Pointer(&counter)), uintptr(counter.size))
	if ok == 0 {
		return 0, err
	}
	return uint64(counter.workingSet), nil
}

func measureMemory() error {
	if err := checkWebView2(); err != nil {
		return err
	}
	done := make(chan error, 1)
	mygo.App.OnWindowAllClosed(func() {})
	mygo.App.WhenReady(func() {
		go func() {
			done <- measureWindowsStates()
			mygo.App.Quit()
		}()
	})
	if err := mygo.App.Run(); err != nil {
		return err
	}
	select {
	case err := <-done:
		return err
	default:
		return errors.New("内存测量未完成")
	}
}

func measureWindowsStates() error {
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()
	tray, err := mygo.NewTray(mygo.TrayOptions{ID: "cv-step1-memory", Title: "CV"})
	if err != nil {
		return err
	}
	defer tray.Destroy()
	win := mygo.NewWindow(mygo.WindowOptions{Title: "CV", Width: 960, Height: 640, Hidden: true})
	defer win.Destroy()
	if err := browser.Load(ctx, win.Page(), "/"); err != nil {
		return err
	}
	win.ShowInactive()
	time.Sleep(2 * time.Second)
	webPID := uint32(win.Page().ProcessID())
	if webPID == 0 {
		return errors.New("页面未返回 WebView2 浏览器进程 ID")
	}
	if err := printWindowsMemory(os.Stdout, "main", webPID); err != nil {
		return err
	}
	// 临时加一个后台网页，检查它与主窗口同时存在时的进程占用。
	hidden, err := browser.NewHiddenPages("cv-step1-memory", windowsMemoryPage)
	if err != nil {
		return err
	}
	if err := hidden.WithPage(ctx, "step1-background.html", func(task *mygo.Window) error {
		if _, err := task.Page().EvalContext(ctx, `document.title`); err != nil {
			return err
		}
		time.Sleep(2 * time.Second)
		return printWindowsMemory(os.Stdout, "background", webPID)
	}); err != nil {
		return err
	}
	win.Destroy()
	time.Sleep(3 * time.Second)
	return printWindowsMemory(os.Stdout, "tray", webPID)
}

func startMemoryCheck() (func(*mygo.Window), error) {
	if err := os.MkdirAll(memoryCheckDir, 0700); err != nil {
		return nil, err
	}
	out, err := os.Create(filepath.Join(memoryCheckDir, "memory-windows.txt"))
	if err != nil {
		return nil, err
	}
	out.Close()
	return runWindowsMemoryCheck, nil
}

func runWindowsMemoryCheck(win *mygo.Window) {
	defer mygo.App.Quit()
	out, err := os.OpenFile(filepath.Join(memoryCheckDir, "memory-windows.txt"), os.O_WRONLY|os.O_TRUNC, 0600)
	if err != nil {
		logf("memory-check：%v", err)
		return
	}
	defer out.Close()
	time.Sleep(8 * time.Second)
	webPID := uint32(win.Page().ProcessID())
	if webPID == 0 {
		fmt.Fprintln(out, "main：页面未返回 WebView2 浏览器进程 ID")
	} else if err := printWindowsMemory(out, "main", webPID); err != nil {
		fmt.Fprintf(out, "main：%v\n", err)
	}
	win.Close()
	time.Sleep(8 * time.Second)
	if err := printWindowsMemory(out, "tray", webPID); err != nil {
		fmt.Fprintf(out, "tray：%v\n", err)
	}
}

func printWindowsMemory(out io.Writer, state string, webPID uint32) error {
	appPID := uint32(os.Getpid())
	app, err := workingSet(appPID)
	if err != nil {
		return err
	}
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(snapshot)

	// 以当前 App 和网页引擎进程为根，排除机器上其他应用的 WebView2。
	children := make(map[uint32][]uint32)
	entry := windows.ProcessEntry32{Size: uint32(unsafe.Sizeof(windows.ProcessEntry32{}))}
	for err = windows.Process32First(snapshot, &entry); err == nil; err = windows.Process32Next(snapshot, &entry) {
		if strings.EqualFold(windows.UTF16ToString(entry.ExeFile[:]), "msedgewebview2.exe") {
			children[entry.ParentProcessID] = append(children[entry.ParentProcessID], entry.ProcessID)
		}
	}
	if !errors.Is(err, windows.ERROR_NO_MORE_FILES) {
		return err
	}
	queue := append([]uint32{webPID}, children[appPID]...)
	seen := map[uint32]bool{0: true}
	var details []string
	total := app
	for len(queue) > 0 {
		pid := queue[0]
		queue = queue[1:]
		if seen[pid] {
			continue
		}
		seen[pid] = true
		queue = append(queue, children[pid]...)
		bytes, err := workingSet(pid)
		if errors.Is(err, windows.ERROR_INVALID_PARAMETER) {
			continue // 关闭窗口后，浏览器进程可能在取样途中退出。
		}
		if err != nil {
			return fmt.Errorf("读不到 WebView2 进程 %d 的内存：%w", pid, err)
		}
		total += bytes
		details = append(details, fmt.Sprintf("%d=%d", pid, bytes))
	}
	slices.Sort(details)
	_, err = fmt.Fprintf(out, "WIN-10 %s working_set_bytes=%d app_bytes=%d webview2=%s\n",
		state, total, app, strings.Join(details, ","))
	return err
}
