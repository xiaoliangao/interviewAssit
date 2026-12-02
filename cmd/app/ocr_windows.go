package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unicode/utf16"

	"golang.org/x/sys/windows"
)

const windowsOCR = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$ocrType = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$resultType = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
$decoderType = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
$bitmapType = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType=WindowsRuntime]
$formatType = [Windows.Graphics.Imaging.BitmapPixelFormat, Windows.Foundation, ContentType=WindowsRuntime]
$alphaType = [Windows.Graphics.Imaging.BitmapAlphaMode, Windows.Foundation, ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and
    $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*'
} | Select-Object -First 1
function Await($operation, [Type]$resultType) {
    $task = $asTask.MakeGenericMethod($resultType).Invoke($null, @($operation))
    $task.GetAwaiter().GetResult()
}

$memory = [System.IO.MemoryStream]::new()
[Console]::OpenStandardInput().CopyTo($memory)
$language = $ocrType::AvailableRecognizerLanguages | Where-Object { $_.LanguageTag -match '^zh(-|$)' } |
    Sort-Object { $_.LanguageTag -notmatch '^zh-(Hans|CN)(-|$)' } | Select-Object -First 1
if ($null -eq $language) { exit 3 }
$engine = $ocrType::TryCreateFromLanguage($language)
if ($null -eq $engine) { exit 3 }

$memory.Position = 0
$stream = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($memory)
$decoder = Await ($decoderType::CreateAsync($stream)) $decoderType
if ($decoder.PixelWidth -gt $ocrType::MaxImageDimension -or $decoder.PixelHeight -gt $ocrType::MaxImageDimension) {
    exit 4
}
$bitmap = Await ($decoder.GetSoftwareBitmapAsync($formatType::Bgra8, $alphaType::Ignore)) $bitmapType
$result = Await ($engine.RecognizeAsync($bitmap)) $resultType
foreach ($line in $result.Lines) { [Console]::WriteLine($line.Text) }
`

type textRecognizer struct{}

func (*textRecognizer) recognizeText(image []byte) (string, error) {
	if len(image) == 0 {
		return "", errors.New("图片为空")
	}
	unavailable := errors.New("系统文字识别不可用，请改用粘贴文字")
	dir, err := windows.GetSystemDirectory()
	if err != nil {
		return "", unavailable
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	encoded := make([]byte, 0, len(windowsOCR)*2)
	for _, ch := range utf16.Encode([]rune(windowsOCR)) {
		encoded = binary.LittleEndian.AppendUint16(encoded, ch)
	}
	// 图片只通过标准输入交给系统 PowerShell，不写入磁盘。
	cmd := exec.CommandContext(ctx, filepath.Join(dir, "WindowsPowerShell", "v1.0", "powershell.exe"),
		"-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", base64.StdEncoding.EncodeToString(encoded))
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	cmd.Stdin = bytes.NewReader(image)
	output, err := cmd.Output()
	if err != nil {
		if ctx.Err() != nil {
			return "", errors.New("文字识别超时，请改用粘贴文字")
		}
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			switch exit.ExitCode() {
			case 3:
				return "", errors.New("系统没有中文识别组件，请改用粘贴文字")
			case 4:
				return "", errors.New("图片尺寸超出系统识别范围，请裁剪图片或改用粘贴文字")
			}
		}
		return "", unavailable
	}
	text := strings.TrimSpace(strings.ReplaceAll(string(output), "\r\n", "\n"))
	if text == "" {
		return "", errors.New("图片里没有识别出文字")
	}
	return text, nil
}
