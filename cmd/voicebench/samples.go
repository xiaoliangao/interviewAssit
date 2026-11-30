package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"cv/internal/voice"
)

type sample struct {
	ID    string
	Terms []string
	Pause time.Duration
	Parts []string
}

func readSamples(dir string) ([]sample, error) {
	data, err := os.ReadFile(filepath.Join(dir, "answers.md"))
	if err != nil {
		return nil, err
	}
	var samples []sample
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if id, ok := strings.CutPrefix(line, "## "); ok {
			if id != fmt.Sprintf("%02d", len(samples)+1) {
				return nil, fmt.Errorf("录音编号不连续: %s", id)
			}
			samples = append(samples, sample{ID: id})
			continue
		}
		if len(samples) == 0 {
			continue
		}
		item := &samples[len(samples)-1]
		if terms, ok := strings.CutPrefix(line, "术语 "); ok {
			item.Terms = strings.Split(terms, "、")
		} else if pause, ok := strings.CutPrefix(line, "停顿 "); ok {
			item.Pause, err = time.ParseDuration(pause)
			if err != nil || item.Pause < time.Second || item.Pause > 3*time.Second {
				return nil, fmt.Errorf("录音 %s 的停顿须为 1 到 3 秒", item.ID)
			}
		} else {
			item.Parts = append(item.Parts, line)
		}
	}
	if len(samples) != 20 {
		return nil, errors.New("answers.md 必须包含 20 段回答")
	}
	for _, item := range samples {
		expected := 1
		if item.Pause > 0 {
			expected = 2
		}
		if len(item.Parts) != expected || len(item.Terms) == 0 {
			return nil, fmt.Errorf("录音 %s 的术语或停顿分段缺失", item.ID)
		}
	}
	return samples, nil
}

func genSamples(ctx context.Context, dir, sayVoice string, samples []sample) error {
	tmp, err := os.MkdirTemp("", "cv-voicebench-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	for _, item := range samples {
		var pcm []byte
		for i, script := range item.Parts {
			part, err := speak(ctx, tmp, sayVoice, script)
			if err != nil {
				return fmt.Errorf("生成录音 %s: %w", item.ID, err)
			}
			pcm = append(pcm, part...)
			if i == 0 && len(item.Parts) == 2 {
				// 保存插入停顿的位置，测量时才发出静音。
				path := filepath.Join(dir, item.ID+".pause")
				if err := os.WriteFile(path, []byte(strconv.Itoa(len(part)/2)+"\n"), 0644); err != nil {
					return err
				}
			}
		}
		if err := os.WriteFile(filepath.Join(dir, item.ID+".wav"), makeWAV(pcm), 0644); err != nil {
			return err
		}
		fmt.Fprintln(os.Stderr, "已生成", item.ID+".wav")
	}
	return nil
}

func speak(ctx context.Context, tmp, sayVoice, text string) ([]byte, error) {
	plain := filepath.Join(tmp, "part.txt")
	aiff := filepath.Join(tmp, "part.aiff")
	wave := filepath.Join(tmp, "part.wav")
	defer os.Remove(aiff)
	defer os.Remove(wave)
	if err := os.WriteFile(plain, []byte(text), 0600); err != nil {
		return nil, err
	}
	for _, command := range []*exec.Cmd{
		exec.CommandContext(ctx, "say", "-v", sayVoice, "-f", plain, "-o", aiff),
		exec.CommandContext(ctx, "afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", aiff, wave),
	} {
		if output, err := command.CombinedOutput(); err != nil {
			return nil, fmt.Errorf("%s: %w (%s)", filepath.Base(command.Path), err, strings.TrimSpace(string(output)))
		}
	}
	data, err := os.ReadFile(wave)
	if err != nil {
		return nil, err
	}
	return decodeWAV(data)
}

func sampleAudio(dir string, item sample) ([]byte, error) {
	prefix := filepath.Join(dir, item.ID)
	data, err := os.ReadFile(prefix + ".wav")
	switch {
	case err == nil:
		data, err = decodeWAV(data)
	case errors.Is(err, os.ErrNotExist):
		data, err = os.ReadFile(prefix + ".pcm")
		if err == nil && (len(data) == 0 || len(data)%2 != 0) {
			err = errors.New("PCM 必须是 16 位单声道音频")
		}
	}
	if err != nil || item.Pause == 0 {
		return data, err
	}
	split, err := os.ReadFile(prefix + ".pause")
	if err != nil {
		return nil, fmt.Errorf("%s 缺少插入停顿的采样点: %w", item.ID, err)
	}
	offset, err := strconv.Atoi(strings.TrimSpace(string(split)))
	if err != nil || offset < 1 || offset >= len(data)/2 {
		return nil, fmt.Errorf("%s 的停顿采样点无效", item.ID)
	}
	silence := int(item.Pause*voice.InputSampleRate/time.Second) * 2
	pcm := make([]byte, len(data)+silence)
	cut := offset * 2
	copy(pcm, data[:cut])
	copy(pcm[cut+silence:], data[cut:])
	return pcm, nil
}

func decodeWAV(data []byte) ([]byte, error) {
	if len(data) < 12 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WAVE" {
		return nil, errors.New("录音不是 RIFF WAV")
	}
	total := int(binary.LittleEndian.Uint32(data[4:8])) + 8
	if total < 12 || total > len(data) {
		return nil, errors.New("WAV 文件长度无效")
	}
	var pcm []byte
	var validFormat bool
	for offset := 12; offset+8 <= total; {
		size := int(binary.LittleEndian.Uint32(data[offset+4:]))
		begin := offset + 8
		if size < 0 || size > total-begin {
			return nil, errors.New("WAV 音频块长度无效")
		}
		chunk := data[begin : begin+size]
		switch string(data[offset : offset+4]) {
		case "fmt ":
			validFormat = len(chunk) >= 16 &&
				binary.LittleEndian.Uint16(chunk[0:]) == 1 &&
				binary.LittleEndian.Uint16(chunk[2:]) == 1 &&
				binary.LittleEndian.Uint32(chunk[4:]) == voice.InputSampleRate &&
				binary.LittleEndian.Uint16(chunk[12:]) == 2 &&
				binary.LittleEndian.Uint16(chunk[14:]) == 16
		case "data":
			pcm = chunk
		}
		offset = begin + size + size%2
	}
	if !validFormat || len(pcm)%2 != 0 {
		return nil, errors.New("WAV 必须是 16 kHz 单声道 16 位 PCM")
	}
	if len(pcm) == 0 {
		return nil, errors.New("WAV 音频为空，请检查本机语音服务是否可用")
	}
	return pcm, nil
}

func makeWAV(pcm []byte) []byte {
	var wav bytes.Buffer
	wav.Grow(len(pcm) + 44)
	for _, field := range []any{
		[]byte("RIFF"), uint32(len(pcm) + 36), []byte("WAVEfmt "), uint32(16), uint16(1),
		uint16(1), uint32(voice.InputSampleRate), uint32(2 * voice.InputSampleRate),
		uint16(2), uint16(16), []byte("data"), uint32(len(pcm)),
	} {
		_ = binary.Write(&wav, binary.LittleEndian, field)
	}
	wav.Write(pcm)
	return wav.Bytes()
}
