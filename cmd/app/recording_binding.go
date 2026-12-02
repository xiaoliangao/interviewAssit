package main

import (
	"context"

	"cv/internal/library"
	"github.com/egoist/mygo"
)

// ImportRecording 在用户选定文件后返回任务编号，关闭文件框返回零。
func (b LibraryBinding) ImportRecording(ctx context.Context, applicationID int64) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	paths, err := chooseFiles(ctx, "导入面试录音", false, []mygo.FileFilter{{Name: "面试录音", Extensions: []string{"mp3", "m4a", "wav"}}})
	if err != nil || len(paths) == 0 {
		return 0, err
	}
	return s.ImportRecording(ctx, applicationID, paths[0])
}

func (b LibraryBinding) RecordingStatus(ctx context.Context, taskID int64) (library.RecordingStatus, error) {
	s, err := b.s()
	if err != nil {
		return library.RecordingStatus{}, err
	}
	return s.RecordingStatus(ctx, taskID)
}
