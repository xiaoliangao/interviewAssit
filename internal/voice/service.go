package voice

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"time"

	"cv/internal/llm"
	"cv/internal/llm/chat"
)

type Options struct {
	Model           string   `json:"model"`
	DeepModel       string   `json:"deepModel"`
	Voice           string   `json:"voice"`
	Question        string   `json:"question"`
	Terms           []string `json:"terms"`
	Opening         string   `json:"opening"`
	ASRSilenceMS    int      `json:"asrSilenceMs"`
	ThinkingPauseMS int      `json:"thinkingPauseMs"`
	FillerAfterMS   int      `json:"fillerAfterMs"`
}

type Secrets struct {
	Bailian BailianConfig `json:"bailian"`
	Chat    chat.Config   `json:"chat"`
}

type Redactor interface {
	Mask(string) string
	Restore(string) string
}

type PassThrough struct{}

func (PassThrough) Mask(text string) string    { return text }
func (PassThrough) Restore(text string) string { return text }

type Coach interface {
	Next(context.Context, string, string) (string, error)
}

type Config struct {
	DataDir     string
	CacheDir    string
	SecretsPath string
	Redactor    Redactor
	Coach       Coach
}

type SessionEvent struct {
	SessionID string `json:"sessionId"`
}

type TranscriptEvent struct {
	SessionEvent
	RoundID string `json:"roundId"`
	ItemID  string `json:"itemId"`
	Who     string `json:"who"`
	Text    string `json:"text"`
	Final   bool   `json:"final"`
}

type AudioEvent struct {
	SessionEvent
	RoundID     string `json:"roundId"`
	UtteranceID string `json:"utteranceId"`
	Seq         int    `json:"seq"`
	PCMBase64   string `json:"pcmBase64"`
	SampleRate  int    `json:"sampleRate"`
	Filler      bool   `json:"filler"`
	Final       bool   `json:"final"`
}

type StopEvent struct {
	SessionEvent
	UtteranceID string `json:"utteranceId"`
	Reason      string `json:"reason"`
}

type Timing struct {
	SessionEvent
	RoundID           string `json:"roundId"`
	UtteranceID       string `json:"utteranceId"`
	SaidDoneMS        int64  `json:"saidDoneMs"`
	TranscriptFinalMS int64  `json:"transcriptFinalMs"`
	RedactionUS       int64  `json:"redactionUs"`
	ModelFirstMS      int64  `json:"modelFirstMs"`
	FirstClauseMS     int64  `json:"firstClauseMs"`
	SynthesisFirstMS  int64  `json:"synthesisFirstMs"`
	ConfirmedMS       int64  `json:"confirmedMs"`
	FillerFirstMS     int64  `json:"fillerFirstMs"`
	PlaybackMS        int64  `json:"playbackMs"`
	PlaybackFiller    bool   `json:"playbackFiller"`
	Reason            string `json:"reason"`
}

type ErrorEvent struct {
	SessionEvent
	Message    string `json:"message"`
	Fallback   bool   `json:"fallback"`
	Transcript string `json:"transcript,omitempty"`
}

type UsageEvent struct {
	SessionEvent
	RoundID         string    `json:"roundId,omitempty"`
	AttemptID       string    `json:"attemptId,omitempty"`
	Service         string    `json:"service"`
	Billing         string    `json:"billing"`
	Cancelled       bool      `json:"cancelled"`
	Reported        bool      `json:"reported"`
	Tokens          llm.Usage `json:"tokens"`
	DurationSeconds float64   `json:"durationSeconds,omitempty"`
	Characters      int       `json:"characters,omitempty"`
}

type Service struct {
	config  Config
	publish func(string, any)
	ctx     context.Context
	cancel  context.CancelFunc

	mu       sync.Mutex
	sessions map[string]*session
}

type session struct {
	SessionEvent
	ctx      context.Context
	cancel   context.CancelFunc
	audio    chan []byte
	commands chan control
	publish  func(string, any)
	emitMu   sync.Mutex
}

type control struct {
	kind      string
	utterance string
	at        int64
}

func New(config Config, publish func(string, any)) *Service {
	if config.Redactor == nil {
		config.Redactor = PassThrough{}
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &Service{
		config: config, publish: publish, sessions: make(map[string]*session), ctx: ctx, cancel: cancel,
	}
}

// Close 在应用退出时回收后台任务，不注册为页面绑定。
func Close(service *Service) {
	service.cancel()
}

func (s *Service) Start(options Options) (string, error) {
	if err := normalizeOptions(&options); err != nil {
		return "", err
	}
	id := newID()
	ctx, cancel := context.WithCancel(s.ctx)
	run := &session{
		SessionEvent: SessionEvent{SessionID: id}, ctx: ctx, cancel: cancel,
		audio: make(chan []byte, 40), commands: make(chan control, 32), publish: s.publish,
	}

	s.mu.Lock()
	if s.ctx.Err() != nil {
		s.mu.Unlock()
		cancel()
		return "", errors.New("语音服务已关闭")
	}
	s.sessions[id] = run
	s.mu.Unlock()
	go func() {
		defer cancel()
		defer func() {
			s.mu.Lock()
			delete(s.sessions, id)
			s.mu.Unlock()
		}()
		s.runSplit(run, options)
	}()
	return id, nil
}

func normalizeOptions(options *Options) error {
	if options.Voice == "" {
		options.Voice = "longanyang"
	}
	if options.ASRSilenceMS == 0 {
		options.ASRSilenceMS = 420
	}
	if options.ThinkingPauseMS == 0 {
		options.ThinkingPauseMS = 3000
	}
	if options.FillerAfterMS == 0 {
		options.FillerAfterMS = 600
	}
	if options.ASRSilenceMS < 200 || options.ASRSilenceMS > 6000 || options.ThinkingPauseMS < 1 || options.ThinkingPauseMS > 30000 || options.FillerAfterMS < 1 || options.FillerAfterMS > 10000 {
		return errors.New("语音断句或垫话阈值超出范围")
	}
	return nil
}

func (s *Service) PushAudio(sessionID, pcmBase64 string) error {
	run, err := s.lookup(sessionID)
	if err != nil {
		return err
	}
	if len(pcmBase64) != base64.StdEncoding.EncodedLen(InputFrameBytes) {
		return errors.New("音频须为每帧 100 毫秒的 16 kHz 单声道 16 位 PCM")
	}
	pcm, err := base64.StdEncoding.DecodeString(pcmBase64)
	if err != nil || len(pcm) != InputFrameBytes {
		return errors.New("PCM Base64 音频帧无效")
	}
	select {
	case run.audio <- pcm:
		return nil
	case <-run.ctx.Done():
		return run.ctx.Err()
	default:
		return errors.New("音频缓冲已满")
	}
}

func (s *Service) AnswerDone(sessionID string) error {
	return s.command(sessionID, control{kind: "answerDone", at: time.Now().UnixMilli()})
}

func (s *Service) MarkPlayback(sessionID, utteranceID string, unixMS int64) error {
	if utteranceID == "" || unixMS <= 0 {
		return errors.New("播放时间或音频标识无效")
	}
	return s.command(sessionID, control{kind: "playback", utterance: utteranceID, at: unixMS})
}

func (s *Service) MarkPlaybackDone(sessionID, utteranceID string) error {
	return s.command(sessionID, control{kind: "playbackDone", utterance: utteranceID})
}

func (s *Service) Stop(sessionID string) error {
	s.mu.Lock()
	run := s.sessions[sessionID]
	delete(s.sessions, sessionID)
	s.mu.Unlock()
	if run != nil {
		run.cancel()
	}
	return nil
}

func (s *Service) command(id string, action control) error {
	run, err := s.lookup(id)
	if err != nil {
		return err
	}
	select {
	case run.commands <- action:
		return nil
	case <-run.ctx.Done():
		return run.ctx.Err()
	default:
		return errors.New("语音控制队列已满")
	}
}

func (s *Service) lookup(id string) (*session, error) {
	s.mu.Lock()
	run := s.sessions[id]
	s.mu.Unlock()
	if run == nil || run.ctx.Err() != nil {
		return nil, errors.New("语音会话已结束或不存在")
	}
	return run, nil
}

func (s *Service) secrets() (Secrets, error) {
	name := s.config.SecretsPath
	if name == "" {
		if s.config.DataDir == "" {
			return Secrets{}, errors.New("未配置 MyGo 用户数据目录")
		}
		name = filepath.Join(s.config.DataDir, "secrets.json")
	}
	return LoadSecrets(name)
}

func LoadSecrets(path string) (Secrets, error) {
	var secrets Secrets
	file, err := os.Open(path)
	if err != nil {
		return secrets, errors.New("无法打开 secrets.json")
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || (runtime.GOOS != "windows" && info.Mode().Perm() != 0600) || info.Size() > 1<<20 {
		return secrets, errors.New("secrets.json 须为权限 0600 的普通文件")
	}
	if err := json.NewDecoder(file).Decode(&secrets); err != nil {
		return secrets, errors.New("无法解析 secrets.json")
	}
	return secrets, nil
}

func (s *session) emit(name string, payload any) {
	if s.publish != nil {
		s.emitMu.Lock()
		defer s.emitMu.Unlock()
		s.publish("voice:"+name, payload)
	}
}

func (s *session) failure(err error, fallback bool, transcript string) {
	if s.ctx.Err() == nil {
		s.emit("error", ErrorEvent{
			SessionEvent: s.SessionEvent, Message: err.Error(), Fallback: fallback, Transcript: transcript,
		})
	}
}

func (s *session) stopAudio(id, reason string) {
	s.emit("stop", StopEvent{SessionEvent: s.SessionEvent, UtteranceID: id, Reason: reason})
}

func (s *session) transcript(round, item, who, text string, final bool) {
	s.emit("transcript", TranscriptEvent{
		SessionEvent: s.SessionEvent, RoundID: round, ItemID: item, Who: who, Text: text, Final: final,
	})
}

func newID() string {
	var bytes [16]byte
	_, _ = rand.Read(bytes[:])
	bytes[6] = 0x40 | (bytes[6] & 0x0f)
	bytes[8] = 0x80 | (bytes[8] & 0x3f)
	encoded := hex.EncodeToString(bytes[:])
	return fmt.Sprintf("%s-%s-%s-%s-%s", encoded[:8], encoded[8:12], encoded[12:16], encoded[16:20], encoded[20:])
}
