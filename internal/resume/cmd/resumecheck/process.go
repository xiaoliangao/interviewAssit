package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"cv/internal/resume"
)

func checkProcess(ctx context.Context, document resume.Resume, reader resume.ReadPDF) error {
	work, err := os.MkdirTemp("", "cv-resume-process-check-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)

	fake := filepath.Join(work, "typst")
	logPath := filepath.Join(work, "runs")
	touchPath := filepath.Join(work, "started")
	script := fmt.Sprintf(`#!/bin/sh
set -eu
if [ "$1" = --version ]; then
  echo 'typst placeholder'
  exit 0
fi
[ "$1" = compile ]
[ "$2" = --ignore-system-fonts ]
[ "$3" = --ignore-embedded-fonts ]
[ "$4" = --font-path ]
[ "$5" = "$PWD/fonts" ]
[ "$6" = --root ]
[ "$7" = "$PWD" ]
[ -f resume.typ ]
[ ! -e resume.pdf ]
[ -L "fonts/Songti.ttc" ]
echo "$PWD" >> '%s'
if [ ! -e '%s' ]; then
  touch '%s'
  exec /bin/sleep 60
fi
exit 42
`, logPath, touchPath, touchPath)
	if err := os.WriteFile(fake, []byte(script), 0700); err != nil {
		return err
	}
	renderer, err := resume.NewRenderer(ctx, fake, resume.MacFontPaths())
	if err != nil {
		return err
	}

	opts := resume.Options{TargetPages: 1}
	start := time.Now()
	finished := make(chan error, 1)
	go func() {
		_, err := renderer.Render(ctx, document, opts, reader)
		finished <- err
	}()
	haveStarted, wait := context.WithTimeout(ctx, 3*time.Second)
	defer wait()
	for {
		if _, err := os.Stat(touchPath); err == nil {
			break
		}
		select {
		case err := <-finished:
			return fmt.Errorf("模拟 Typst 未启动：%w", err)
		case <-haveStarted.Done():
			return haveStarted.Err()
		case <-time.After(15 * time.Millisecond):
		}
	}

	queued, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
	defer cancel()
	if _, err := renderer.Render(queued, document, opts, reader); !errors.Is(err, context.DeadlineExceeded) {
		return fmt.Errorf("第二次排版未等待空闲的 Typst：%v", err)
	}
	log, err := os.ReadFile(logPath)
	if err != nil {
		return err
	}
	first := strings.TrimSpace(string(log))
	if strings.Contains(first, "\n") {
		return fmt.Errorf("同时启动了多个 Typst 排版进程")
	}
	if err := <-finished; !errors.Is(err, context.DeadlineExceeded) {
		return fmt.Errorf("排版超时错误无效：%v", err)
	}
	elapsed := time.Since(start)
	if elapsed < 29*time.Second || elapsed > 34*time.Second {
		return fmt.Errorf("排版超时耗时异常：%v", elapsed)
	}
	if _, err := renderer.Render(ctx, document, opts, reader); err == nil || !strings.Contains(err.Error(), "exit status 42") {
		return fmt.Errorf("排版失败未返回退出状态：%v", err)
	}
	log, err = os.ReadFile(logPath)
	if err != nil {
		return err
	}
	dirs := strings.Split(strings.TrimSpace(string(log)), "\n")
	if len(dirs) != 2 || dirs[0] == dirs[1] {
		return fmt.Errorf("排版重用了临时目录")
	}
	for _, dir := range dirs {
		if _, err := os.Stat(dir); !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("排版临时目录未清理")
		}
	}
	fmt.Printf("进程检查通过：隔离参数、串行、%s 超时、非零退出和临时目录清理\n", elapsed.Round(time.Millisecond))
	return nil
}
