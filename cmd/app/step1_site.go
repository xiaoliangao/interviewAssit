package main

import (
	"bufio"
	"context"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"cv/internal/browser"
	"cv/pagescripts"
	"github.com/egoist/mygo"
)

func openStep1Site(args []string) error {
	sessions := browser.NewSessions()
	var address, title string
	var session *mygo.Session
	var action siteAction
	switch {
	case len(args) == 1 && args[0] == "boss":
		address, title, session = "https://www.zhipin.com/", "BOSS 直聘", sessions.Boss
	case len(args) >= 2 && args[0] == "jobs" && isHTTPS(args[1]):
		address, title, session = args[1], "官网与网申", sessions.Jobs
		var err error
		action, err = newSiteAction(args[2:])
		if err != nil {
			return err
		}
	default:
		return fmt.Errorf("请指定 boss 或 jobs 和官网 HTTPS 地址")
	}

	mygo.App.OnWindowCreated(func(win *mygo.Window) {
		win.Page().OnWillNavigate(func(e *mygo.NavigateEvent) {
			if !isHTTPS(e.URL) {
				e.PreventDefault()
			}
		})
		win.Page().SetWindowOpenHandler(func(req mygo.WindowOpenRequest) *mygo.WindowOptions {
			if !req.UserInitiated || !isHTTPS(req.URL) {
				return nil
			}
			return &mygo.WindowOptions{Page: mygo.PageOptions{Untrusted: true}}
		})
	})

	result := make(chan error, 1)
	mygo.App.WhenReady(func() {
		win := mygo.NewWindow(mygo.WindowOptions{Title: title, Width: 1100, Height: 760, Hidden: true,
			Page: mygo.PageOptions{Session: session, Untrusted: true}})
		var world *browser.World
		if action.script != "" {
			var err error
			world, err = browser.AttachWorld(win, "")
			if err != nil {
				result <- err
				win.Destroy()
				return
			}
		}
		if err := win.Page().LoadURL(address); err != nil {
			result <- err
			win.Destroy()
			return
		}
		win.Show()
		if world != nil {
			go func() {
				err := action.run(address, world)
				if err != nil {
					fmt.Fprintln(os.Stderr, err)
				}
				result <- err
			}()
		}
	})
	if err := mygo.App.Run(); err != nil {
		return err
	}
	select {
	case err := <-result:
		return err
	default:
		return nil
	}
}

func isHTTPS(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil
}

type siteAction struct {
	script string
	input  any
}

func newSiteAction(args []string) (siteAction, error) {
	switch {
	case len(args) == 0:
		return siteAction{}, nil
	case len(args) == 3 && args[0] == "upload":
		pdf, err := os.ReadFile(args[2])
		if err != nil {
			return siteAction{}, err
		}
		input, err := pagescripts.NewPDFInput(args[1], filepath.Base(args[2]), pdf)
		return siteAction{script: pagescripts.UploadPDF, input: input}, err
	case len(args) == 5 && args[0] == "select":
		input := pagescripts.NewSearchInput(args[1], args[2], args[3], args[4], 5*time.Second)
		return siteAction{script: pagescripts.SelectOption, input: input}, nil
	default:
		return siteAction{}, fmt.Errorf("请指定 upload 文件框选择器 样例PDF 或 select 输入框选择器 选项选择器 查询词 完整选项")
	}
}

func (a siteAction) run(address string, world *browser.World) error {
	fmt.Println("请在窗口内到达已授权的测试表单，确认目标字段后，在终端按回车执行一次。")
	line, err := bufio.NewReader(os.Stdin).ReadString('\n')
	if err != nil || strings.TrimSpace(line) != "" {
		return fmt.Errorf("已取消表单验证")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	input := struct {
		URL   string `json:"url"`
		Value any    `json:"value"`
	}{address, a.input}
	result, err := world.Eval(ctx, false, `
		if (location.origin !== new URL(data.url).origin) {
			throw new Error("页面来源与命令指定的来源不一致");
		}
		data = data.value;
	`+a.script, input)
	if err == nil {
		fmt.Println(string(result))
	}
	return err
}
