//go:build !darwin && !windows

package main

import "errors"

type textRecognizer struct{}

// 其他系统的截图识别待 Windows 版接 Windows.Media.Ocr（WIN-05）；接不上时只能贴文字。
func (*textRecognizer) recognizeText([]byte) (string, error) {
	return "", errors.New("本机文字识别不可用，请直接粘贴文字")
}
