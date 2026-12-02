package main

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"

	"cv/internal/store"
	"cv/internal/voice/transcribe"
)

func probeTranscribe(args []string) error {
	if len(args) != 1 {
		return errors.New("用法：go run ./cmd/probe transcribe <录音文件>")
	}
	path, err := filepath.Abs(args[0])
	if err != nil {
		return errors.New("录音路径无效")
	}
	info, err := transcribe.CheckFile(path)
	if err != nil {
		return err
	}
	dir := os.Getenv("CV_DATA_DIR")
	if dir == "" {
		base, err := os.UserConfigDir()
		if err != nil {
			return err
		}
		dir = filepath.Join(base, "CV")
	}
	c, err := transcribe.New(filepath.Join(dir, "secrets.json"))
	if err != nil {
		return err
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
	defer cancel()
	db, err := store.Open(ctx, dir)
	if err != nil {
		return err
	}
	defer db.Close()
	file, err := c.Upload(ctx, path, info.Size(), info.ModTime().UnixNano())
	if err != nil {
		return err
	}
	usageID, err := transcribe.BeginUsage(ctx, db, 0, "probe-"+rand.Text())
	if err != nil {
		return err
	}
	id, err := c.Submit(ctx, file)
	if err != nil {
		return err
	}
	result, err := c.Wait(ctx, id)
	if saveErr := transcribe.FinishUsage(ctx, db, usageID, result.Seconds); saveErr != nil {
		return saveErr
	}
	if err != nil {
		return err
	}
	if result.Seconds == nil {
		fmt.Fprintln(os.Stderr, "百炼未报告计费时长")
	} else {
		fmt.Fprintf(os.Stderr, "%s · %d 秒 · 目录价约 %.4f 元\n", transcribe.Model, *result.Seconds, float64(*result.Seconds)*0.00022)
	}
	fmt.Println(result.Text)
	return nil
}
