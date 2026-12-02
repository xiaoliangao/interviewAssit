//go:build !ios

package main

import (
	"context"
	"embed"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"time"
	"unsafe"

	"cv/internal/browser"
	"github.com/ebitengine/purego"
	"github.com/egoist/mygo"
)

//go:embed step1-background.html
var background embed.FS

func measureMemory() error {
	sampler, err := newFootprintSampler()
	if err != nil {
		return err
	}
	hidden, err := browser.NewHiddenPages("cv-step1-memory", background)
	if err != nil {
		return err
	}
	done := make(chan error, 1)
	mygo.App.OnWindowAllClosed(func() {})
	mygo.App.WhenReady(func() {
		go func() {
			done <- measureStates(sampler, hidden)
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

func measureStates(s footprintSampler, hidden browser.HiddenPages) error {
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()
	tray, err := mygo.NewTray(mygo.TrayOptions{ID: "cv-step1-memory", Title: "CV"})
	if err != nil {
		return err
	}
	defer tray.Destroy()

	warm, err := memoryMain(ctx)
	if err != nil {
		return err
	}
	warm.Destroy()
	time.Sleep(3 * time.Second)
	if err := s.print("tray"); err != nil {
		return err
	}

	main, err := memoryMain(ctx)
	if err != nil {
		return err
	}
	defer main.Destroy()
	time.Sleep(2 * time.Second)
	if err := s.print("main", main.Page()); err != nil {
		return err
	}

	return hidden.WithPage(ctx, "step1-background.html", func(task *mygo.Window) error {
		if _, err := task.Page().EvalContext(ctx, `document.title`); err != nil {
			return err
		}
		time.Sleep(2 * time.Second)
		return s.print("background", main.Page(), task.Page())
	})
}

func memoryMain(ctx context.Context) (*mygo.Window, error) {
	win := mygo.NewWindow(mygo.WindowOptions{Title: "CV", Width: 960, Height: 640, Hidden: true})
	if err := browser.Load(ctx, win.Page(), "/"); err != nil {
		win.Destroy()
		return nil, err
	}
	win.ShowInactive()
	return win, nil
}

type footprintSampler struct {
	pid         int32
	before      map[int32]string
	footprint   func(int32) (uint64, error)
	responsible func(int32) int32
}

func newFootprintSampler() (footprintSampler, error) {
	pid := int32(os.Getpid())
	before, err := webKitProcesses()
	if err != nil {
		return footprintSampler{}, err
	}
	lib, err := purego.Dlopen("/usr/lib/libSystem.B.dylib", purego.RTLD_NOW|purego.RTLD_LOCAL)
	if err != nil {
		return footprintSampler{}, err
	}
	var usage func(pid, flavor int32, buffer unsafe.Pointer) int32
	purego.RegisterLibFunc(&usage, lib, "proc_pid_rusage")
	responsibleSymbol, err := purego.Dlsym(lib, "responsibility_get_pid_responsible_for_pid")
	if err != nil {
		return footprintSampler{}, fmt.Errorf("无法查询 WebKit 进程归属: %w", err)
	}
	var responsible func(int32) int32
	purego.RegisterFunc(&responsible, responsibleSymbol)
	return footprintSampler{
		pid: pid, before: before, responsible: responsible,
		footprint: func(pid int32) (uint64, error) {
			// proc_pid_rusage 的 RUSAGE_INFO_V2 中，ri_phys_footprint 位于字节 72。
			var info [512]byte
			if usage(pid, 2, unsafe.Pointer(&info[0])) != 0 {
				return 0, fmt.Errorf("读不到进程 %d 的物理内存", pid)
			}
			return binary.LittleEndian.Uint64(info[72:80]), nil
		},
	}, nil
}

func (s footprintSampler) print(state string, pages ...*mygo.Page) error {
	app, err := s.footprint(s.pid)
	if err != nil {
		return err
	}
	candidates, err := webKitProcesses()
	if err != nil {
		return err
	}
	pids := map[int32]string{}
	owner := s.responsible(s.pid)
	for pid, name := range candidates {
		if _, wasRunning := s.before[pid]; !wasRunning && owner > 0 && s.responsible(pid) == owner {
			pids[pid] = name
		}
	}
	contents := map[int]bool{}
	for _, page := range pages {
		pid := page.ProcessID()
		if pid == 0 {
			return errors.New("页面未返回 WebKit 内容进程 ID")
		}
		contents[pid] = true
		pids[int32(pid)] = "WebContent"
		if gpu := page.GPUProcessID(); gpu > 0 {
			pids[int32(gpu)] = "GPU"
		}
	}
	total := app
	var details []string
	for pid, name := range pids {
		bytes, err := s.footprint(pid)
		if err != nil {
			if contents[int(pid)] {
				return err
			}
			continue // 已退出的缓存进程没有本次内存占用。
		}
		total += bytes
		details = append(details, fmt.Sprintf("%s[%d]=%d", name, pid, bytes))
	}
	slices.Sort(details)
	fmt.Printf("MYGO-16 %s total_bytes=%d app_bytes=%d active_content=%d webkit=%s\n",
		state, total, app, len(contents), strings.Join(details, ","))
	return nil
}

func webKitProcesses() (map[int32]string, error) {
	data, err := exec.Command("/bin/ps", "-axww", "-o", "pid=,comm=").Output()
	if err != nil {
		return nil, err
	}
	processes := map[int32]string{}
	for line := range strings.SplitSeq(string(data), "\n") {
		pidText, path, ok := strings.Cut(strings.TrimSpace(line), " ")
		if !ok {
			continue
		}
		_, name, found := strings.Cut(path, "/com.apple.WebKit.")
		if !found {
			continue
		}
		name, _, _ = strings.Cut(name, ".xpc")
		pid, err := strconv.ParseInt(pidText, 10, 32)
		if err == nil {
			processes[int32(pid)] = name
		}
	}
	return processes, nil
}

// --memory-check <目录>（BRW-15）：真 App（核心、菜单栏图标、绑定都在）用一次性数据目录启动，
// 主窗口打开且没有后台任务时量一次，关掉主窗口只剩菜单栏时再量一次。和活动监视器一样，算上 App 名下的 WebKit 进程。
// 仅在命令行自检时设置输出目录。
var memoryCheckDir string

// startMemoryCheck 在 App 起来之前记下已有的 WebKit 进程（终端等别的 App 的），之后只算新出来的。
func startMemoryCheck() (func(*mygo.Window), error) {
	sampler, err := newFootprintSampler()
	if err != nil {
		return nil, err
	}
	return func(win *mygo.Window) { runMemoryCheck(sampler, win) }, nil
}

func runMemoryCheck(sampler footprintSampler, win *mygo.Window) {
	defer mygo.App.Quit()
	time.Sleep(8 * time.Second)
	if err := sampler.print("main", win.Page()); err != nil {
		logf("memory-check：%v", err)
	}
	win.Close()
	time.Sleep(8 * time.Second)
	if err := sampler.print("tray"); err != nil {
		logf("memory-check：%v", err)
	}
}
