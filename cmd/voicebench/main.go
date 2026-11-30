package main

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"cv/internal/voice"
)

const defaultSamples = "docs/step1/voice-samples"
const frameTime = 100 * time.Millisecond

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	if err := execute(ctx, os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

type candidate struct {
	Name    string
	Model   string
	Secrets string
}

type extraCandidates []candidate

func (c *extraCandidates) String() string { return "标签=配置路径" }
func (c *extraCandidates) Set(arg string) error {
	name, path, ok := strings.Cut(arg, "=")
	if !ok || name == "" || path == "" {
		return errors.New("--candidate 使用 标签=secrets.json路径")
	}
	*c = append(*c, candidate{Name: name, Secrets: path})
	return nil
}

func execute(ctx context.Context, args []string) error {
	if len(args) > 0 && args[0] == "generate" {
		fs := flag.NewFlagSet("generate", flag.ContinueOnError)
		dir := fs.String("samples", defaultSamples, "录音稿和录音目录")
		sayVoice := fs.String("say-voice", "Tingting", "macOS say 声音")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		samples, err := readSamples(*dir)
		if err != nil {
			return err
		}
		return genSamples(ctx, *dir, *sayVoice, samples)
	}

	defaultData, _ := os.UserConfigDir()
	defaultData = filepath.Join(defaultData, "CV")
	fs := flag.NewFlagSet("voicebench", flag.ContinueOnError)
	dir := fs.String("samples", defaultSamples, "录音稿和录音目录")
	secrets := fs.String("secrets", filepath.Join(defaultData, "secrets.json"), "权限为 0600 的密钥文件")
	cache := fs.String("cache", filepath.Join(defaultData, "cache", "voice-filler"), "垫话音频缓存目录")
	voiceName := fs.String("voice", "longanyang", "CosyVoice 声音")
	models := fs.String("models", "", "同一接口下逗号分隔的候选模型")
	deep := fs.String("deep-model", "", "复盘模型，为空时用当前候选模型")
	question := fs.String("question", "请举例说明你如何设计并验证一个高流量后端系统。", "面试问题")
	asr := fs.Int("asr-ms", 420, "ASR 句末静音阈值")
	thinking := fs.Int("thinking-ms", 3000, "从转写定稿到判定答完的等待")
	filler := fs.Int("filler-ms", 600, "判定答完后播放垫话的等待")
	ending := fs.String("end", "silence", "判定答完方式，silence 或 button")
	wait := fs.Duration("wait", 20*time.Second, "录音播完后等待首个正式音频包的上限")
	limit := fs.Int("limit", 20, "每个候选模型使用前几段录音")
	var candidates extraCandidates
	fs.Var(&candidates, "candidate", "附加候选模型，标签=secrets.json路径，可重复")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 0 || (*ending != "silence" && *ending != "button") || *limit < 1 || *limit > 20 || *wait <= 0 {
		return errors.New("测量参数无效")
	}
	samples, err := readSamples(*dir)
	if err != nil {
		return err
	}
	type recording struct {
		item sample
		pcm  []byte
	}
	var recordings []recording
	for _, item := range samples[:*limit] {
		pcm, err := sampleAudio(*dir, item)
		if err != nil {
			return fmt.Errorf("读取录音 %s: %w", item.ID, err)
		}
		recordings = append(recordings, recording{item: item, pcm: pcm})
	}

	var all []candidate
	for name := range strings.SplitSeq(*models, ",") {
		if name = strings.TrimSpace(name); name != "" {
			all = append(all, candidate{Name: name, Model: name, Secrets: *secrets})
		}
	}
	if len(all) == 0 && (len(candidates) == 0 || flagWasSet(fs, "secrets")) {
		all = append(all, candidate{Name: "default", Secrets: *secrets})
	}
	all = append(all, candidates...)
	var results []candidateResult
	failed := false
	for _, choice := range all {
		out := candidateResult{Name: choice.Name, Model: choice.Model, End: *ending}
		settings, err := voice.LoadSecrets(choice.Secrets)
		if err != nil {
			out.Error = err.Error()
			results = append(results, out)
			failed = true
			continue
		}
		if out.Model == "" {
			out.Model = settings.Chat.Model
		}
		if out.Model == "" {
			out.Error = "缺少 chat.model"
			results = append(results, out)
			failed = true
			continue
		}
		for _, recording := range recordings {
			opts := voice.Options{
				Model: out.Model, DeepModel: *deep, Voice: *voiceName, Question: *question,
				Terms: recording.item.Terms, ASRSilenceMS: *asr, ThinkingPauseMS: *thinking, FillerAfterMS: *filler,
			}
			row := measure(ctx, choice.Secrets, *cache, opts, recording.item, recording.pcm, *ending, *wait)
			out.Rows = append(out.Rows, row)
			if row.Error != "" {
				failed = true
			}
			fmt.Fprintln(os.Stderr, out.Name, recording.item.ID, row.Error)
			if ctx.Err() != nil {
				break
			}
		}
		out.summarize()
		results = append(results, out)
		if ctx.Err() != nil {
			break
		}
	}

	encoder := json.NewEncoder(os.Stdout)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(results); err != nil {
		return err
	}
	if failed {
		return errors.New("部分录音没有取得完整的语音首包结果")
	}
	return ctx.Err()
}

func flagWasSet(fs *flag.FlagSet, name string) bool {
	var present bool
	fs.Visit(func(f *flag.Flag) {
		if f.Name == name {
			present = true
		}
	})
	return present
}

type roundObservation struct {
	timing voice.Timing
	first  int64
	real   int64
}

type observer struct {
	mu      sync.Mutex
	changed chan struct{}
	ready   bool
	err     string
	rounds  map[string]*roundObservation
	items   map[string]string
	order   []string
}

func (o *observer) receive(_ string, value any) {
	o.mu.Lock()
	defer o.mu.Unlock()
	round := func(id string) *roundObservation {
		r := o.rounds[id]
		if r == nil {
			r = &roundObservation{}
			o.rounds[id] = r
		}
		return r
	}
	switch event := value.(type) {
	case voice.SessionEvent:
		o.ready = true
	case voice.ErrorEvent:
		o.err = event.Message
	case voice.TranscriptEvent:
		if event.Who == "user" && event.Final {
			if _, exists := o.items[event.ItemID]; !exists {
				o.order = append(o.order, event.ItemID)
			}
			o.items[event.ItemID] = event.Text
		}
	case voice.Timing:
		round(event.RoundID).timing = event
	case voice.AudioEvent:
		if event.Final || event.PCMBase64 == "" {
			break
		}
		r := round(event.RoundID)
		now := time.Now().UnixMilli()
		if r.first == 0 {
			r.first = now
		}
		if r.real == 0 && !event.Filler {
			r.real = now
		}
	}
	select {
	case o.changed <- struct{}{}:
	default:
	}
}

func (o *observer) status() (bool, string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.ready, o.err
}

type row struct {
	Sample      string           `json:"sample"`
	PauseMS     int64            `json:"pauseMs"`
	SpeechEndMS int64            `json:"speechEndMs,omitempty"`
	FirstPCMMS  int64            `json:"firstPcmMs,omitempty"`
	RealPCMMS   int64            `json:"realPcmMs,omitempty"`
	Timing      *voice.Timing    `json:"timing,omitempty"`
	Milestones  map[string]int64 `json:"relativeMs"`
	Matched     []string         `json:"matchedTerms"`
	Expected    []string         `json:"expectedTerms"`
	Premature   int              `json:"prematureRounds"`
	Error       string           `json:"error,omitempty"`
}

func (o *observer) snapshot(result *row) {
	o.mu.Lock()
	defer o.mu.Unlock()
	var transcript strings.Builder
	for _, id := range o.order {
		transcript.WriteString(o.items[id])
		transcript.WriteByte(' ')
	}
	recognized := normalizeTerm(transcript.String())
	result.Matched = nil
	for _, term := range result.Expected {
		if strings.Contains(recognized, normalizeTerm(term)) {
			result.Matched = append(result.Matched, term)
		}
	}
	result.Premature = 0
	var best *roundObservation
	for _, r := range o.rounds {
		if r.first == 0 || result.SpeechEndMS == 0 {
			continue
		}
		if r.first < result.SpeechEndMS {
			result.Premature++
		} else if best == nil || r.first < best.first {
			best = r
		}
	}
	if best == nil {
		return
	}
	result.Timing = &voice.Timing{}
	*result.Timing = best.timing
	result.FirstPCMMS, result.RealPCMMS = best.first, best.real
	result.Milestones = make(map[string]int64)
	for name, stamp := range map[string]int64{
		"transcriptFinal": best.timing.TranscriptFinalMS,
		"modelFirst":      best.timing.ModelFirstMS,
		"firstClause":     best.timing.FirstClauseMS,
		"synthesisFirst":  best.timing.SynthesisFirstMS,
		"confirmed":       best.timing.ConfirmedMS,
		"firstPcm":        best.first,
		"firstRealPcm":    best.real,
	} {
		if stamp != 0 {
			result.Milestones[name] = stamp - result.SpeechEndMS
		}
	}
}

func measure(ctx context.Context, secrets, cache string, opts voice.Options, item sample, pcm []byte, ending string, wait time.Duration) (result row) {
	result = row{Sample: item.ID, PauseMS: item.Pause.Milliseconds(), Expected: item.Terms}
	o := &observer{
		changed: make(chan struct{}, 1), rounds: make(map[string]*roundObservation), items: make(map[string]string),
	}
	service := voice.New(voice.Config{SecretsPath: secrets, CacheDir: cache}, o.receive)
	defer voice.Close(service)
	id, err := service.Start(opts)
	if err != nil {
		result.Error = err.Error()
		return
	}
	defer service.Stop(id)
	defer o.snapshot(&result)

	ready := time.NewTimer(18 * time.Second)
	defer ready.Stop()
	for {
		available, failure := o.status()
		if failure != "" {
			result.Error = failure
			return
		}
		if available {
			break
		}
		select {
		case <-ctx.Done():
			result.Error = ctx.Err().Error()
			return
		case <-ready.C:
			result.Error = "等待实时转写启动超时"
			return
		case <-o.changed:
		}
	}

	lastSpeech := lastAudibleSample(pcm)
	if lastSpeech == 0 {
		result.Error = "录音没有可测量的声音"
		return
	}
	ticker := time.NewTicker(frameTime)
	defer ticker.Stop()
	finalFrame := (lastSpeech + voice.InputFrameBytes/2 - 1) / (voice.InputFrameBytes / 2)
	var frameCount int
	var deadline time.Time
	for {
		select {
		case <-ctx.Done():
			result.Error = ctx.Err().Error()
			return
		case <-ticker.C:
		}
		if _, failure := o.status(); failure != "" {
			result.Error = failure
			return
		}
		frameCount++
		offset := (frameCount - 1) * voice.InputFrameBytes
		buffer := make([]byte, voice.InputFrameBytes)
		if offset < len(pcm) {
			copy(buffer, pcm[offset:min(len(pcm), offset+voice.InputFrameBytes)])
		}
		if err := service.PushAudio(id, base64.StdEncoding.EncodeToString(buffer)); err != nil {
			result.Error = err.Error()
			return
		}
		if frameCount == finalFrame {
			now := time.Now()
			tail := frameCount*(voice.InputFrameBytes/2) - lastSpeech
			result.SpeechEndMS = now.Add(-time.Duration(tail) * time.Second / voice.InputSampleRate).UnixMilli()
			deadline = now.Add(wait)
			if ending == "button" {
				if err := service.AnswerDone(id); err != nil {
					result.Error = err.Error()
					return
				}
			}
		}
		if !deadline.IsZero() {
			o.snapshot(&result)
			if result.RealPCMMS != 0 && result.Timing != nil && result.Timing.TranscriptFinalMS != 0 {
				return
			}
			if time.Now().After(deadline) {
				result.Error = "等待当前回答的正式语音首包或转写定稿超时"
				return
			}
		}
	}
}

func lastAudibleSample(pcm []byte) int {
	for end := len(pcm); end >= 2; end -= 2 {
		value := int16(binary.LittleEndian.Uint16(pcm[end-2 : end]))
		if value > 256 || value < -256 {
			return end / 2
		}
	}
	return 0
}

func normalizeTerm(text string) string {
	return strings.Map(func(r rune) rune {
		if r >= 'Ａ' && r <= 'Ｚ' || r >= 'ａ' && r <= 'ｚ' || r >= '０' && r <= '９' {
			r -= 0xFEE0
		}
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, text)
}

type stats struct {
	N      int   `json:"n"`
	Median int64 `json:"medianMs"`
	P90    int64 `json:"p90Ms"`
}

type candidateResult struct {
	Name            string           `json:"name"`
	Model           string           `json:"model"`
	End             string           `json:"end"`
	Rows            []row            `json:"rows"`
	Stats           map[string]stats `json:"statsMs"`
	TermsMatched    int              `json:"termsMatched"`
	TermsExpected   int              `json:"termsExpected"`
	TermAccuracy    float64          `json:"termAccuracy"`
	PrematureRounds int              `json:"prematureRounds"`
	Error           string           `json:"error,omitempty"`
}

func (c *candidateResult) summarize() {
	points := make(map[string][]int64)
	for _, row := range c.Rows {
		c.TermsMatched += len(row.Matched)
		c.TermsExpected += len(row.Expected)
		c.PrematureRounds += row.Premature
		for name, ms := range row.Milestones {
			points[name] = append(points[name], ms)
		}
	}
	if c.TermsExpected > 0 {
		c.TermAccuracy = float64(c.TermsMatched) / float64(c.TermsExpected)
	}
	c.Stats = make(map[string]stats, len(points))
	for name, values := range points {
		slices.Sort(values)
		n := len(values)
		c.Stats[name] = stats{N: n, Median: (values[(n-1)/2] + values[n/2]) / 2, P90: values[(9*n+9)/10-1]}
	}
}
