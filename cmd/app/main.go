package main

import (
	"context"
	"log"
	"os"
	"path/filepath"
	"runtime"

	"github.com/egoist/mygo"

	"cv/internal/browser"
	"cv/internal/voice"
)

// Voice 是实时语音面试的服务，页面里叫 Voice.start、Voice.pushAudio……
type Voice struct{ *voice.Service }

func logf(format string, args ...any) { log.Printf(format, args...) }

// appCore 是数据库、队列这些后台服务，main 里打开，退出时关。
var appCore *core

// Greeter is callable from the frontend: `mygo generate` turns its methods
// into typed TypeScript functions in src/mygo.ts.
type Greeter struct{}

// Greet returns a greeting for name.
func (Greeter) Greet(name string) string {
	if name == "" {
		name = "stranger"
	}
	return "Hello, " + name + "! This message comes from Go."
}

// SystemInfo describes the machine the app runs on.
type SystemInfo struct {
	OS        string `json:"os"`
	Arch      string `json:"arch"`
	GoVersion string `json:"goVersion"`
}

// Info returns information about the system.
func (Greeter) Info() SystemInfo {
	return SystemInfo{OS: runtime.GOOS, Arch: runtime.GOARCH, GoVersion: runtime.Version()}
}

func main() {
	if len(os.Args) == 3 && os.Args[1] == "--lab-check" {
		labCheckDir = os.Args[2]
	} else if len(os.Args) == 3 && os.Args[1] == "--memory-check" {
		memoryCheckDir = os.Args[2]
	} else if len(os.Args) == 4 && os.Args[1] == "--demo-check" {
		demoCheckDir, demoModelURL = os.Args[2], os.Args[3]
	} else if handled, err := runStep1(os.Args[1:]); handled {
		if err != nil {
			log.Fatal(err)
		}
		return
	}
	useOverlayScrollbars()
	mygo.Bind(Greeter{})
	var memoryCheck func(*mygo.Window)
	if memoryCheckDir != "" {
		check, err := startMemoryCheck()
		if err != nil {
			log.Fatal(err)
		}
		memoryCheck = check
	}

	resources, err := mygo.App.Path(mygo.PathResources)
	if err != nil {
		log.Fatal(err)
	}
	dataDir, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		log.Fatal(err)
	}
	if dir := os.Getenv("CV_DATA_DIR"); dir != "" {
		// 开发时用另一份数据目录，和命令行的同名变量一致
		dataDir = dir
	}
	if checkDir := labCheckDir + demoCheckDir + memoryCheckDir; checkDir != "" {
		// 自检用一次性的数据目录，不碰你真正的数据
		dataDir = filepath.Join(checkDir, "data")
		if err := os.MkdirAll(dataDir, 0o700); err != nil {
			log.Fatal(err)
		}
	}
	appCore, err = openCore(dataDir)
	if err != nil {
		log.Fatal(err)
	}
	defer appCore.Close()
	// 导入旧简历：PDF 在隐藏页面里用 pdf.js 读文字（和简历排版的回读同一个页面，另开一个协议名）
	if pages, err := browser.NewHiddenPages("cv-read", os.DirFS(filepath.Join(resources, "hidden"))); err == nil {
		appCore.setPDFReader(pages)
	} else {
		log.Printf("读 PDF 的隐藏页面没建成：%v", err)
	}
	mygo.BindAs("ModelSettings", appCore.Models.Settings())
	mygo.BindAs("Inbox", Inbox{appCore.Cards})
	mygo.BindAs("Assistant", Assistant{appCore.Assistant})
	mygo.BindAs("Appearance", Appearance{appCore.DB})
	mygo.BindAs("Memories", Memories{appCore.Memory})
	mygo.BindAs("Profile", ProfileBinding{appCore.Profile})
	mygo.BindAs("Intake", IntakeBinding{appCore.Intake})
	mygo.BindAs("Background", Background{appCore.Queue})
	browserBinding, offBrowser := openBrowserHost(appCore, labCheckDir != "" || demoCheckDir != "")
	defer offBrowser()
	mygo.BindAs("Browser", browserBinding)
	defer watchBackground(appCore.Queue)()
	// 上次选的浅色 / 深色在窗口出来之前就套上，打开时不会先闪一下
	if theme, err := loadTheme(context.Background(), appCore.DB); err == nil {
		mygo.Theme.SetSource(mygo.ThemeSource(theme.Appearance))
	}
	mygo.Bind(newResumeLab(resources))
	voiceService := voice.New(voice.Config{DataDir: dataDir}, publishVoice)
	defer voice.Close(voiceService)
	mygo.Bind(Voice{voiceService})

	checking := labCheckDir != "" || demoCheckDir != ""
	// 主窗口关掉后 App 留在菜单栏继续跑（BRW-12）；点 Dock 图标重新打开
	mygo.App.OnWindowAllClosed(func() {})
	mygo.App.OnActivate(func(hasVisibleWindows bool) {
		if !hasVisibleWindows {
			openMainWindow("")
		}
	})
	mygo.App.WhenReady(func() {
		win := openMainWindow("")
		if !checking {
			startTray()
		}
		if labCheckDir != "" {
			go runLabCheck(win)
		}
		if demoCheckDir != "" {
			go runDemoCheck(win)
		}
		if memoryCheck != nil {
			go memoryCheck(win)
		}
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
