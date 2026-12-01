package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"

	"github.com/egoist/mygo"

	"cv/internal/ipc"
)

// 界面驱动（12-01 加，测试用）：App 以 CV_UI_DRIVE=1 启动时，本机通道多两个方法——
// ui.eval 在主窗口里执行一段脚本（可以 await，return 的值原样带回），ui.shot 把主窗口截图写到指定的绝对路径。
// 用 scripts/ui.py 调，你在窗口里看得到每一步。平时不注册；本机通道本来只有本机这个账户能连（0600）。
// 不进命令行 cv：cv 的命令和助手的工具表一一对应（AGT-23）。
func uiDriveMethods() map[string]ipc.Handler {
	if os.Getenv("CV_UI_DRIVE") != "1" {
		return nil
	}
	return map[string]ipc.Handler{
		"ui.eval": func(ctx context.Context, raw json.RawMessage) (any, error) {
			var request struct {
				Script string `json:"script"`
			}
			if json.Unmarshal(raw, &request) != nil || request.Script == "" {
				return nil, ipc.ErrInvalidParams
			}
			win, err := drivenWindow()
			if err != nil {
				return nil, err
			}
			return win.Page().EvalContext(ctx, request.Script)
		},
		"ui.shot": func(_ context.Context, raw json.RawMessage) (any, error) {
			var request struct {
				Path string `json:"path"`
			}
			if json.Unmarshal(raw, &request) != nil || !filepath.IsAbs(request.Path) || filepath.Ext(request.Path) != ".png" {
				return nil, ipc.ErrInvalidParams
			}
			win, err := drivenWindow()
			if err != nil {
				return nil, err
			}
			png, err := win.CapturePage()
			if err != nil {
				return nil, err
			}
			if err := os.WriteFile(request.Path, png, 0o600); err != nil {
				return nil, err
			}
			return map[string]any{"path": request.Path, "bytes": len(png)}, nil
		},
	}
}

func drivenWindow() (*mygo.Window, error) {
	mainWindow.Lock()
	win := mainWindow.win
	mainWindow.Unlock()
	if win == nil || win.IsDestroyed() {
		return nil, errors.New("主窗口没有打开")
	}
	return win, nil
}
