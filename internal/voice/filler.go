package voice

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

const fillerText = "嗯，好。"

func loadFiller(ctx context.Context, cacheDir, voice string, synth Synthesizer, run *session) []byte {
	var path string
	if cacheDir != "" {
		key := sha256.Sum256([]byte(voice + "\x00cosyvoice-v3-flash\x0024000\x00" + fillerText))
		path = filepath.Join(cacheDir, fmt.Sprintf("%x.pcm", key))
		if pcm, err := os.ReadFile(path); err == nil && validFiller(pcm) {
			return pcm
		}
	}

	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	input := make(chan string, 1)
	input <- fillerText
	close(input)
	var pcm []byte
	err := synth.Stream(ctx, input, func(chunk Synthesis) {
		switch {
		case chunk.Usage:
			run.emit("usage", UsageEvent{
				SessionEvent: run.SessionEvent, Service: "filler", Billing: "api",
				Cancelled: ctx.Err() != nil, Reported: chunk.Reported, Characters: chunk.Characters,
			})
		case chunk.Restart:
			pcm = nil
		case len(pcm) < 4*SpeechSampleRate:
			pcm = append(pcm, chunk.PCM...)
		}
	})
	if err != nil || !validFiller(pcm) {
		return nil
	}
	if path != "" {
		saveFiller(path, pcm)
	}
	return pcm
}

func validFiller(pcm []byte) bool {
	return len(pcm) != 0 && len(pcm) <= 4*SpeechSampleRate && len(pcm)%2 == 0
}

func saveFiller(path string, pcm []byte) {
	dir := filepath.Dir(path)
	if os.MkdirAll(dir, 0700) != nil {
		return
	}
	file, err := os.CreateTemp(dir, ".filler-")
	if err != nil {
		return
	}
	defer os.Remove(file.Name())
	_, writeErr := file.Write(pcm)
	closeErr := file.Close()
	if writeErr == nil && closeErr == nil {
		_ = os.Rename(file.Name(), path)
	}
}
