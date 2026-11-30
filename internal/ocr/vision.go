package ocr

import (
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"path/filepath"
	"runtime"

	"github.com/egoist/mygo"
)

type Result struct {
	Lines []string `json:"lines"`
}

// Recognize 调用 App 内的 Vision 程序。识别结果由调用方决定是否保存。
func Recognize(ctx context.Context, image string) (Result, error) {
	if runtime.GOOS != "darwin" {
		return Result{}, fmt.Errorf("Vision 文字识别仅在 macOS 可用")
	}
	resources, err := mygo.App.Path(mygo.PathResources)
	if err != nil {
		return Result{}, err
	}
	data, err := exec.CommandContext(ctx, filepath.Join(resources, "bin", "cv-vision-ocr"), image).Output()
	if err != nil {
		if ctx.Err() != nil {
			return Result{}, ctx.Err()
		}
		return Result{}, fmt.Errorf("运行 Vision 文字识别: %w", err)
	}
	var result Result
	if err := json.Unmarshal(data, &result); err != nil {
		return Result{}, fmt.Errorf("读取 Vision 结果: %w", err)
	}
	return result, nil
}
