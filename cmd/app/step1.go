package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"time"

	"cv/internal/ocr"
)

func runStep1(args []string) (bool, error) {
	if len(args) == 0 {
		return false, nil
	}
	switch args[0] {
	case "--step1-test-core":
		if len(args) != 2 {
			return true, fmt.Errorf("需要测试页面目录")
		}
		return true, serveTestCore(args[1])
	case "--step1-ocr":
		if len(args) != 2 {
			return true, fmt.Errorf("需要 OCR 样例图片路径")
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		result, err := ocr.Recognize(ctx, args[1])
		if err != nil {
			return true, err
		}
		text := strings.Join(strings.Fields(strings.Join(result.Lines, "")), "")
		if !strings.Contains(text, "求职进度截图测试") || !strings.Contains(text, "软件开发工程师") {
			return true, fmt.Errorf("Vision 结果与中文夹具不符")
		}
		fmt.Print("MYGO-13 ")
		return true, json.NewEncoder(os.Stdout).Encode(result)
	case "--step1-site":
		return true, openStep1Site(args[1:])
	case "--step1-memory":
		return true, measureMemory()
	default:
		return false, nil
	}
}
