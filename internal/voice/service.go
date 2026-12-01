package voice

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"sync"
	"time"

	"cv/internal/followup"
	"cv/internal/llm/redact"
	"cv/internal/store/sqlitegen"
)

const (
	InputSampleRate  = 16000
	InputFrameBytes  = InputSampleRate * 2 / 10
	SpeechSampleRate = 24000

	MicReady       = "ready"
	MicUnavailable = "unavailable"
	MicDenied      = "denied"
	MicUnknown     = "unknown"

	DefaultRealtimeModel = "qwen3.8-omni-flash-realtime"
	DefaultRealtimeVoice = "Tina"
)

type Options struct {
	ApplicationID   *int64 `json:"applicationId,omitempty"`
	MaxMinutes      int    `json:"maxMinutes,omitempty"`
	MaxCostMicroCNY int64  `json:"maxCostMicroCny,omitempty"`
	MaxFollowUps    int    `json:"maxFollowUps,omitempty"`
	InterviewID     int64  `json:"interviewId,omitempty"`
	Microphone      string `json:"microphone,omitempty"`
}

type Config struct {
	DataDir          string
	SecretsPath      string
	Endpoint         string // 仅供本机假服务使用，连接时不读取和发送密钥。
	RealtimeModel    string
	RealtimeVoice    string
	SilenceMS        int
	ExamineTimeoutMS int
}

type Budget interface {
	RemainingMicroCNY(context.Context) (int64, error)
}

type BudgetFunc func(context.Context) (int64, error)

func (f BudgetFunc) RemainingMicroCNY(ctx context.Context) (int64, error) { return f(ctx) }

type UsageStore interface {
	InsertUsage(context.Context, sqlitegen.InsertUsageParams) (int64, error)
}

type SettingReader interface {
	GetSetting(context.Context, string) (json.RawMessage, error)
}

type TranscriptRedactor interface {
	Session(context.Context, redact.Scope) (*redact.Session, error)
}

type SecretReader interface {
	Read() (map[string]json.RawMessage, error)
}

type Deps struct {
	Examiner followup.Examiner
	DB       UsageStore
	Budget   Budget
	Settings SettingReader
	Redactor TranscriptRedactor
	Secrets  SecretReader
	Now      func() time.Time
	Log      *slog.Logger
}

type Estimate struct {
	InterviewID        int64  `json:"interviewId"`
	RealtimeModel      string `json:"realtimeModel"`
	RealtimePriceKnown bool   `json:"realtimePriceKnown"`
	VoiceMicroCNY      int64  `json:"voiceMicroCny"`
	ModelMicroCNY      int64  `json:"modelMicroCny"`
	TotalMicroCNY      int64  `json:"totalMicroCny"`
	RemainingMicroCNY  int64  `json:"remainingMicroCny"`
	CanStart           bool   `json:"canStart"`
}

type StartResult struct {
	SessionEvent
	State string `json:"state"` // voice、text
}

type SessionEvent struct {
	SessionID   string `json:"sessionId"`
	InterviewID int64  `json:"interviewId"`
}

type TranscriptEvent struct {
	SessionEvent
	RoundID     string `json:"roundId"`
	ItemID      string `json:"itemId"`
	Who         string `json:"who"`
	Text        string `json:"text"`
	Final       bool   `json:"final"`
	Interrupted bool   `json:"interrupted,omitempty"`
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
	Turn        int    `json:"turn"`
	Index       int    `json:"index"`
}

type StopEvent struct {
	SessionEvent
	UtteranceID string `json:"utteranceId"`
	Reason      string `json:"reason"`
}

type Timing struct {
	SessionEvent
	RoundID                   string `json:"roundId"`
	UtteranceID               string `json:"utteranceId,omitempty"`
	SaidDoneMS                int64  `json:"saidDoneMs"`
	TranscriptFinalMS         int64  `json:"transcriptFinalMs,omitempty"`
	TransitionFirstMS         int64  `json:"transitionFirstMs,omitempty"`
	QuestionFirstMS           int64  `json:"questionFirstMs,omitempty"`
	TransitionFirstPCMDelayMS *int64 `json:"transitionFirstPcmDelayMs,omitempty"`
	QuestionFirstPCMDelayMS   *int64 `json:"questionFirstPcmDelayMs,omitempty"`
	TransitionPlaybackMS      int64  `json:"transitionPlaybackMs,omitempty"`
	QuestionPlaybackMS        int64  `json:"questionPlaybackMs,omitempty"`
	Reason                    string `json:"reason"`
}

type ExamineEvent struct {
	SessionEvent
	State string `json:"state"`
}

type ErrorEvent struct {
	SessionEvent
	Code              string          `json:"code"`
	Message           string          `json:"message"`
	Fallback          bool            `json:"fallback"`
	Transcript        string          `json:"transcript,omitempty"`
	PendingAnswer     followup.Answer `json:"pendingAnswer"`
	VoiceCostMicroCNY int64           `json:"voiceCostMicroCny"`
}

type UsageEvent struct {
	SessionEvent
	RoundID            string `json:"roundId,omitempty"`
	AttemptID          string `json:"attemptId"`
	Service            string `json:"service"`
	Provider           string `json:"provider"`
	Billing            string `json:"billing"`
	Cancelled          bool   `json:"cancelled"`
	Reported           bool   `json:"reported"`
	InputTokens        int64  `json:"inputTokens"`
	OutputTokens       int64  `json:"outputTokens"`
	InputAudioTokens   int64  `json:"inputAudioTokens"`
	OutputAudioTokens  int64  `json:"outputAudioTokens"`
	CostMicroCNY       *int64 `json:"costMicroCny"`
	TotalVoiceMicroCNY int64  `json:"totalVoiceMicroCny"`
}

type EndEvent struct {
	SessionEvent
	Reason            string `json:"reason"`
	VoiceCostMicroCNY int64  `json:"voiceCostMicroCny"`
}

type Service struct {
	config  Config
	deps    Deps
	publish func(string, any)
	ctx     context.Context
	cancel  context.CancelFunc

	mu       sync.Mutex
	wg       sync.WaitGroup
	prepared map[int64]prepared
	active   *session
}

type prepared struct {
	options  Options
	estimate Estimate
	brief    followup.Brief
	settings realtimeSettings
}

type session struct {
	SessionEvent
	ctx      context.Context
	cancel   context.CancelFunc
	commands chan control
	publish  func(string, any)
}

type control struct {
	kind      string
	utterance string
	audio     string
	at        int64
}

var ErrBudget = errors.New("预计花费超过本月剩余额度")

func New(config Config, publish func(string, any), deps ...Deps) *Service {
	var d Deps
	if len(deps) != 0 {
		d = deps[0]
	}
	if d.Now == nil {
		d.Now = time.Now
	}
	if d.Log == nil {
		d.Log = slog.Default()
	}
	if d.Settings == nil {
		d.Settings, _ = d.DB.(SettingReader)
	}
	if d.Redactor == nil {
		d.Redactor, _ = d.Budget.(TranscriptRedactor)
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &Service{config: config, deps: d, publish: publish, prepared: make(map[int64]prepared), ctx: ctx, cancel: cancel}
}

// Close 等待语音账单和面试收尾先于宿主关闭数据库。
func Close(service *Service) {
	service.mu.Lock()
	service.cancel()
	service.mu.Unlock()
	service.wg.Wait()
}

func (s *Service) Prepare(options Options) (Estimate, error) {
	if s.deps.Examiner == nil || s.deps.DB == nil || s.deps.Budget == nil {
		return Estimate{}, errors.New("语音面试依赖未配置")
	}
	if options.MaxMinutes < 0 || options.MaxMinutes > 1440 ||
		options.MaxCostMicroCNY < 0 || options.MaxFollowUps < 0 {
		return Estimate{}, errors.New("模拟面试设置超出范围")
	}
	s.mu.Lock()
	if s.ctx.Err() != nil {
		s.mu.Unlock()
		return Estimate{}, s.ctx.Err()
	}
	s.wg.Add(1)
	s.mu.Unlock()
	defer s.wg.Done()
	settings, err := s.settings(s.ctx)
	if err != nil {
		return Estimate{}, err
	}
	id, err := s.deps.Examiner.Prepare(s.ctx, followup.MockOptions{
		ApplicationID: options.ApplicationID, Mode: "voice", MaxMinutes: options.MaxMinutes,
		MaxCostMicroCNY: options.MaxCostMicroCNY, MaxFollowUps: options.MaxFollowUps,
	})
	if err != nil || id <= 0 {
		return Estimate{}, errors.New("准备模拟面试失败")
	}
	brief, err := s.deps.Examiner.Brief(s.ctx, id)
	if err != nil {
		return Estimate{}, errors.New("无法读取面试材料")
	}
	if brief.MaxMinutes > 0 && brief.MaxMinutes <= 1440 {
		options.MaxMinutes = brief.MaxMinutes
	}
	if options.MaxMinutes == 0 {
		options.MaxMinutes = 45
	}
	if options.MaxCostMicroCNY == 0 {
		options.MaxCostMicroCNY = 5_000_000
	}
	model, err := s.deps.Examiner.EstimateMicroCNY(s.ctx, id)
	if err != nil || model < 0 {
		return Estimate{}, errors.New("无法估计主考官花费")
	}
	estimate := estimateCost(settings, brief, options.MaxMinutes, id, model)
	remaining, err := s.deps.Budget.RemainingMicroCNY(s.ctx)
	if err != nil {
		return Estimate{}, errors.New("无法读取本月剩余额度")
	}
	estimate.RemainingMicroCNY = max(remaining, 0)
	estimate.CanStart = estimate.RemainingMicroCNY > 0 && estimate.TotalMicroCNY <= estimate.RemainingMicroCNY
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx.Err() != nil {
		return Estimate{}, s.ctx.Err()
	}
	s.prepared[id] = prepared{options: options, estimate: estimate, brief: brief, settings: settings}
	return estimate, nil
}

func (s *Service) StartPrepared(interviewID int64, microphone string) (StartResult, error) {
	result := StartResult{SessionEvent: SessionEvent{InterviewID: interviewID}, State: "text"}
	switch microphone {
	case MicUnknown, MicDenied, MicUnavailable, MicReady:
	default:
		return result, errors.New("麦克风状态无效")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.prepared[interviewID]
	if !ok || s.ctx.Err() != nil {
		return result, errors.New("请先准备模拟面试")
	}
	if microphone != MicReady {
		if microphone != MicUnknown {
			delete(s.prepared, interviewID)
		}
		return result, nil
	}
	if s.active != nil {
		return result, errors.New("请先结束当前语音面试")
	}
	remaining, err := s.deps.Budget.RemainingMicroCNY(s.ctx)
	if err != nil {
		return result, errors.New("无法读取本月剩余额度")
	}
	if remaining <= 0 || p.estimate.TotalMicroCNY > remaining {
		return result, ErrBudget
	}
	var id [16]byte
	_, _ = rand.Read(id[:])
	result.SessionID, result.State = hex.EncodeToString(id[:]), "voice"
	ctx, cancel := context.WithCancel(s.ctx)
	run := &session{
		SessionEvent: result.SessionEvent, ctx: ctx, cancel: cancel,
		commands: make(chan control, 64), publish: s.publish,
	}
	s.active = run
	delete(s.prepared, interviewID)
	s.wg.Go(func() {
		defer func() {
			run.cancel()
			s.mu.Lock()
			s.active = nil
			s.mu.Unlock()
		}()
		s.runRealtime(run, p)
	})
	return result, nil
}

func (s *Service) Start(options Options) (string, error) {
	run, err := s.StartPrepared(options.InterviewID, options.Microphone)
	return run.SessionID, err
}

func (s *Service) PushAudio(sessionID, pcmBase64 string) error {
	if len(pcmBase64) != base64.StdEncoding.EncodedLen(InputFrameBytes) {
		return errors.New("音频须为每帧 100 毫秒的 16 kHz 单声道 16 位 PCM")
	}
	var pcm [InputFrameBytes + 2]byte
	if n, err := base64.StdEncoding.Decode(pcm[:], []byte(pcmBase64)); err != nil || n != InputFrameBytes {
		return errors.New("PCM Base64 音频帧无效")
	}
	return s.command(sessionID, control{kind: "audio", audio: pcmBase64})
}

func (s *Service) AnswerDone(sessionID string) error {
	return s.command(sessionID, control{kind: "answerDone", at: s.deps.Now().UnixMilli()})
}

func (s *Service) SpeechStarted(sessionID string) error {
	return s.command(sessionID, control{kind: "speech", at: s.deps.Now().UnixMilli()})
}

func (s *Service) MarkPlayback(sessionID, utteranceID string, unixMS int64) error {
	if utteranceID == "" || unixMS <= 0 {
		return errors.New("播放时间或音频标识无效")
	}
	return s.command(sessionID, control{kind: "playback", utterance: utteranceID, at: unixMS})
}

func (s *Service) MarkPlaybackDoneAt(sessionID, utteranceID string, unixMS int64) error {
	if utteranceID == "" || unixMS <= 0 {
		return errors.New("播放时间或音频标识无效")
	}
	return s.command(sessionID, control{kind: "playbackDone", utterance: utteranceID, at: unixMS})
}

func (s *Service) MarkPlaybackDone(sessionID, utteranceID string) error {
	return s.MarkPlaybackDoneAt(sessionID, utteranceID, s.deps.Now().UnixMilli())
}

func (s *Service) UseText(sessionID string) error {
	return s.command(sessionID, control{kind: "text"})
}

func (s *Service) Stop(sessionID string) error {
	run, err := s.lookup(sessionID)
	if err == nil {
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
		return errors.New("语音发送队列已满")
	}
}

func (s *Service) lookup(id string) (*session, error) {
	s.mu.Lock()
	run := s.active
	s.mu.Unlock()
	if run == nil || run.SessionID != id || run.ctx.Err() != nil {
		return nil, errors.New("语音会话已结束或不存在")
	}
	return run, nil
}

func (s *session) emit(name string, payload any) {
	if s.publish != nil {
		s.publish("voice:"+name, payload)
	}
}
