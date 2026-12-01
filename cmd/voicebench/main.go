package main

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"time"

	"cv/internal/followup"
	"cv/internal/store/sqlitegen"
	"cv/internal/voice"
	"cv/internal/voice/fakert"
)

func main() {
	pcmPath := flag.String("pcm", "", "16 kHz 单声道 s16le 原始 PCM 文件")
	secrets := flag.String("secrets", "", "百炼 secrets.json 文件（权限 0600）")
	fake := flag.Bool("fake", false, "使用本机假实时接口")
	manual := flag.Bool("answer-done", false, "音频送完后模拟按空格")
	silence := flag.Int("silence-ms", 3000, "服务端 VAD 静音时长（毫秒）")
	flag.Parse()
	if *pcmPath == "" || (!*fake && *secrets == "") {
		flag.Usage()
		os.Exit(2)
	}
	config := voice.Config{SecretsPath: *secrets, SilenceMS: *silence}
	if *fake {
		server := fakert.New("")
		defer server.Close()
		config.Endpoint = server.URL
	}
	pcm, err := os.ReadFile(*pcmPath)
	if err == nil && (len(pcm) == 0 || len(pcm)%2 != 0) {
		err = errors.New("PCM 文件为空或没有对齐 16 位采样")
	}
	if err == nil {
		err = measure(config, pcm, *manual)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

type examiner struct{}

func (examiner) Prepare(context.Context, followup.MockOptions) (int64, error) { return 1, nil }
func (examiner) EstimateMicroCNY(context.Context, int64) (int64, error)       { return 0, nil }
func (examiner) End(context.Context, int64, string) error                     { return nil }
func (examiner) Heard(context.Context, int64, followup.Line, int64) error     { return nil }
func (examiner) Brief(context.Context, int64) (followup.Brief, error) {
	return followup.Brief{
		Role: "后端开发模拟面试", Opening: followup.Outline{Ask: "请说说你做过的一次性能优化。"},
		Pool: []string{"怎样验证缓存命中率？"},
	}, nil
}
func (examiner) Examine(context.Context, int64) (followup.Outline, error) {
	return followup.Outline{Ask: "你如何证明优化带来的性能提升？", Turn: 1}, nil
}

type meter struct{}

func (meter) InsertUsage(context.Context, sqlitegen.InsertUsageParams) (int64, error) {
	return 1, nil
}

func (meter) GetSetting(_ context.Context, key string) (json.RawMessage, error) {
	if key != "models.prices" {
		return nil, sql.ErrNoRows
	}
	return json.RawMessage(`{"qwen3.8-omni-flash-realtime":{"Currency":"CNY","InputMicroPerMillion":1500000,"OutputMicroPerMillion":4500000,"InputAudioMicroPerMillion":6000000,"OutputAudioMicroPerMillion":12000000}}`), nil
}

func measure(config voice.Config, pcm []byte, manual bool) error {
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(len(pcm)/32000)*time.Second+30*time.Second)
	defer cancel()
	events := make(chan any, 64)
	service := voice.New(config, func(_ string, payload any) {
		switch payload.(type) {
		case voice.AudioEvent, voice.ErrorEvent, voice.Timing:
			select {
			case events <- payload:
			case <-ctx.Done():
			}
		}
	}, voice.Deps{
		Examiner: examiner{}, DB: meter{},
		Budget: voice.BudgetFunc(func(context.Context) (int64, error) { return 100_000_000, nil }),
	})
	defer func() {
		cancel()
		voice.Close(service)
	}()
	estimate, err := service.Prepare(voice.Options{MaxMinutes: 2})
	if err != nil {
		return err
	}
	start, err := service.StartPrepared(estimate.InterviewID, voice.MicReady)
	if err != nil {
		return err
	}
	writes := make(chan error, 1)
	started := false
	for {
		select {
		case <-ctx.Done():
			return errors.New("等待过渡语或下一问的语音首包超时")
		case err := <-writes:
			if err != nil {
				return err
			}
		case payload := <-events:
			switch e := payload.(type) {
			case voice.ErrorEvent:
				return errors.New(e.Message)
			case voice.AudioEvent:
				if e.Seq == 0 {
					_ = service.MarkPlayback(e.SessionID, e.UtteranceID, time.Now().UnixMilli())
				}
				if e.Final {
					_ = service.MarkPlaybackDone(e.SessionID, e.UtteranceID)
				}
				if e.Final && e.RoundID == "opening" && !started {
					started = true
					go func() { writes <- feed(ctx, service, start.SessionID, pcm, manual) }()
				}
			case voice.Timing:
				if e.TransitionFirstPCMDelayMS != nil && e.QuestionFirstPCMDelayMS != nil {
					return json.NewEncoder(os.Stdout).Encode(e)
				}
			}
		}
	}
}

func feed(ctx context.Context, service *voice.Service, session string, pcm []byte, manual bool) error {
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for frame := 0; ; frame++ {
		select {
		case <-ctx.Done():
			return nil
		case <-tick.C:
		}
		var batch [voice.InputFrameBytes]byte
		offset := frame * voice.InputFrameBytes
		if offset < len(pcm) {
			copy(batch[:], pcm[offset:min(offset+len(batch), len(pcm))])
		} else if manual {
			return service.AnswerDone(session)
		}
		if err := service.PushAudio(session, base64.StdEncoding.EncodeToString(batch[:])); err != nil {
			return err
		}
	}
}
