package voice

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/coder/websocket"
)

const (
	InputSampleRate  = 16000
	InputFrameBytes  = InputSampleRate * 2 / 10
	SpeechSampleRate = 24000
)

type BailianConfig struct {
	APIKey      string `json:"api_key"`
	WorkspaceID string `json:"workspace_id"`
}

type Recognition struct {
	ID       string
	Text     string
	Final    bool
	Begin    bool
	Ready    bool
	Reset    bool
	EndAt    time.Time
	Duration float64
}

type Recognizer interface {
	Run(context.Context, <-chan []byte, func(Recognition)) error
}

type Synthesis struct {
	PCM        []byte
	Rate       int
	Restart    bool
	Characters int
	Usage      bool
	Reported   bool
}

type Synthesizer interface {
	Stream(context.Context, <-chan string, func(Synthesis)) error
}

type Bailian struct {
	endpoint string
	key      string
}

var workspacePattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$`)

func NewBailian(config BailianConfig) (*Bailian, error) {
	if config.APIKey == "" {
		return nil, errors.New("缺少 bailian.api_key")
	}
	if !workspacePattern.MatchString(config.WorkspaceID) {
		return nil, errors.New("bailian.workspace_id 无效")
	}
	return &Bailian{
		endpoint: "wss://" + config.WorkspaceID + ".cn-beijing.maas.aliyuncs.com/api-ws/v1/inference",
		key:      config.APIKey,
	}, nil
}

type taskCommand struct {
	Header struct {
		Action    string `json:"action"`
		TaskID    string `json:"task_id"`
		Streaming string `json:"streaming"`
	} `json:"header"`
	Payload any `json:"payload"`
}

type taskEvent struct {
	Header struct {
		Event  string `json:"event"`
		TaskID string `json:"task_id"`
	} `json:"header"`
	Payload struct {
		Output struct {
			Sentence *struct {
				ID        int    `json:"sentence_id"`
				Text      string `json:"text"`
				Begin     bool   `json:"sentence_begin"`
				Final     bool   `json:"sentence_end"`
				Heartbeat bool   `json:"heartbeat"`
				EndMS     *int64 `json:"end_time"`
			} `json:"sentence"`
		} `json:"output"`
		Usage *struct {
			Duration   float64 `json:"duration"`
			Characters *int    `json:"characters"`
		} `json:"usage"`
	} `json:"payload"`
}

type taskFrame struct {
	event taskEvent
	pcm   []byte
	err   error
}

type voiceTask struct {
	id     string
	conn   *websocket.Conn
	frames <-chan taskFrame
	close  context.CancelFunc
}

var errDisconnected = errors.New("百炼语音连接中断")

func command(action, id string, payload any) taskCommand {
	var message taskCommand
	message.Header.Action = action
	message.Header.TaskID = id
	message.Header.Streaming = "duplex"
	message.Payload = payload
	return message
}

func runPayload(task, function, model string, parameters, input any) map[string]any {
	return map[string]any{
		"task_group": "audio", "task": task, "function": function, "model": model,
		"parameters": parameters, "input": input,
	}
}

func (b *Bailian) openTask(ctx context.Context, payload any) (*voiceTask, error) {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	header := http.Header{"Authorization": {"Bearer " + b.key}}
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	conn, response, err := websocket.Dial(ctx, b.endpoint, &websocket.DialOptions{
		HTTPHeader: header, HTTPClient: client,
	})
	if err != nil {
		if response != nil && response.StatusCode >= 400 && response.StatusCode < 500 {
			return nil, fmt.Errorf("百炼语音握手返回 HTTP %d", response.StatusCode)
		}
		return nil, errDisconnected
	}

	frames := make(chan taskFrame, 16)
	readCtx, stop := context.WithCancel(context.Background())
	conn.SetReadLimit(1 << 20)
	t := &voiceTask{id: newID(), conn: conn, frames: frames, close: stop}
	go t.read(readCtx, frames)
	if err := t.send(ctx, "run-task", payload); err != nil {
		t.closeNow()
		return nil, err
	}
	select {
	case <-ctx.Done():
		t.closeNow()
		return nil, errDisconnected
	case f := <-t.frames:
		if f.err == nil && f.event.Header.Event == "task-started" {
			return t, nil
		}
		t.closeNow()
		if f.err != nil {
			return nil, f.err
		}
		return nil, errors.New("百炼语音未启动任务")
	}
}

func (t *voiceTask) read(ctx context.Context, frames chan<- taskFrame) {
	for {
		kind, data, err := t.conn.Read(ctx)
		f := taskFrame{}
		switch {
		case err != nil:
			f.err = errDisconnected
		case kind == websocket.MessageBinary:
			f.pcm = data
		case json.Unmarshal(data, &f.event) != nil:
			f.err = errors.New("百炼语音返回无效事件")
		case f.event.Header.TaskID != t.id:
			continue
		case f.event.Header.Event == "task-failed":
			f.err = errors.New("百炼语音任务失败")
		}
		select {
		case <-ctx.Done():
			return
		case frames <- f:
		}
		if f.err != nil || f.event.Header.Event == "task-finished" {
			return
		}
	}
}

func (t *voiceTask) closeNow() {
	t.close()
	_ = t.conn.CloseNow()
}

func (t *voiceTask) send(ctx context.Context, action string, payload any) error {
	body, err := json.Marshal(command(action, t.id, payload))
	if err != nil {
		return err
	}
	return t.write(ctx, websocket.MessageText, body)
}

func (t *voiceTask) write(ctx context.Context, typ websocket.MessageType, body []byte) error {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	if err := t.conn.Write(ctx, typ, body); err != nil {
		return errDisconnected
	}
	return nil
}

func taskInput(input map[string]string) map[string]any {
	if input == nil {
		input = map[string]string{}
	}
	return map[string]any{"input": input}
}

type bailianASR struct {
	service *Bailian
	payload any
}

func (b *Bailian) Recognizer(question string, terms []string, silenceMS int) Recognizer {
	return bailianASR{service: b, payload: asrPayload(question, terms, silenceMS)}
}

func asrPayload(question string, terms []string, silenceMS int) any {
	input := map[string]any{}
	contextText := "面试问题：" + question + "\n专业术语：" + strings.Join(terms, "、")
	runes := []rune(contextText)
	var hints []map[string]any
	for len(runes) > 0 && len(hints) < 5 {
		length := min(len(runes), 400)
		hints = append(hints, map[string]any{
			"role":    "user",
			"content": []map[string]string{{"type": "input_text", "text": string(runes[:length])}},
		})
		runes = runes[length:]
	}
	input["context"] = hints
	return runPayload("asr", "recognition", "fun-asr-realtime", map[string]any{
		"format": "pcm", "sample_rate": InputSampleRate, "max_sentence_silence": silenceMS, "heartbeat": true,
	}, input)
}

func (a bailianASR) Run(ctx context.Context, pcm <-chan []byte, emit func(Recognition)) error {
	chunk, err := a.once(ctx, pcm, nil, emit)
	if errors.Is(err, errDisconnected) && ctx.Err() == nil {
		emit(Recognition{Reset: true})
		_, err = a.once(ctx, pcm, chunk, emit)
	}
	return err
}

func (a bailianASR) once(ctx context.Context, pcm <-chan []byte, retry []byte, emit func(Recognition)) ([]byte, error) {
	t, err := a.service.openTask(ctx, a.payload)
	if err != nil {
		return retry, err
	}
	defer t.closeNow()
	emit(Recognition{Ready: true})
	var origin time.Time
	var previousID string
	write := func(chunk []byte) error {
		if origin.IsZero() {
			origin = time.Now().Add(-time.Duration(len(chunk)/2) * time.Second / InputSampleRate)
		}
		return t.write(ctx, websocket.MessageBinary, chunk)
	}
	if len(retry) > 0 {
		if err := write(retry); err != nil {
			return retry, err
		}
	}
	for {
		select {
		case <-ctx.Done():
			if pcm != nil {
				stop, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
				_ = t.send(stop, "finish-task", taskInput(nil))
				cancel()
			}
			return nil, ctx.Err()
		case chunk, ok := <-pcm:
			if !ok {
				if err := t.send(ctx, "finish-task", taskInput(nil)); err != nil {
					return nil, err
				}
				pcm = nil
			} else if err := write(chunk); err != nil {
				return chunk, err
			}
		case f := <-t.frames:
			if f.err != nil {
				return nil, f.err
			}
			if f.event.Header.Event == "task-finished" {
				if pcm == nil {
					return nil, nil
				}
				return nil, errDisconnected
			}
			if result, ok := recognize(f.event, previousID, origin); ok {
				previousID = result.ID
				emit(result)
			}
		}
	}
}

func recognize(event taskEvent, previousID string, origin time.Time) (Recognition, bool) {
	sentence := event.Payload.Output.Sentence
	if event.Header.Event != "result-generated" || sentence == nil || sentence.Heartbeat || sentence.ID <= 0 {
		return Recognition{}, false
	}
	id := fmt.Sprintf("%s/%d", event.Header.TaskID, sentence.ID)
	result := Recognition{
		ID: id, Text: sentence.Text, Final: sentence.Final, Begin: sentence.Begin || id != previousID,
	}
	if sentence.EndMS != nil && *sentence.EndMS >= 0 && !origin.IsZero() {
		now := time.Now()
		result.EndAt = origin.Add(time.Duration(*sentence.EndMS) * time.Millisecond)
		if result.EndAt.After(now) {
			result.EndAt = now
		}
	}
	if event.Payload.Usage != nil && sentence.Final {
		result.Duration = event.Payload.Usage.Duration
	}
	return result, true
}

type bailianTTS struct {
	service *Bailian
	voice   string
}

func (b *Bailian) Synthesizer(voice string) Synthesizer {
	return bailianTTS{service: b, voice: voice}
}

func (a bailianTTS) Stream(ctx context.Context, clauses <-chan string, emit func(Synthesis)) error {
	var sent []string
	closed, audible, err := a.once(ctx, clauses, &sent, emit)
	if errors.Is(err, errDisconnected) && ctx.Err() == nil {
		if audible {
			emit(Synthesis{Restart: true})
		}
		if closed {
			finished := make(chan string)
			close(finished)
			clauses = finished
		}
		_, _, err = a.once(ctx, clauses, &sent, emit)
	}
	return err
}

func (a bailianTTS) once(ctx context.Context, clauses <-chan string, sent *[]string, emit func(Synthesis)) (bool, bool, error) {
	payload := runPayload("tts", "SpeechSynthesizer", "cosyvoice-v3-flash", map[string]any{
		"text_type": "PlainText", "voice": a.voice, "format": "pcm", "sample_rate": SpeechSampleRate,
	}, map[string]string{})
	t, err := a.service.openTask(ctx, payload)
	if err != nil {
		return false, false, err
	}
	defer t.closeNow()
	var characters *int
	var submitted int
	defer func() {
		if characters != nil {
			emit(Synthesis{Usage: true, Characters: *characters, Reported: true})
		} else if submitted > 0 {
			emit(Synthesis{Usage: true, Characters: submitted})
		}
	}()
	updateUsage := func(event taskEvent) {
		if event.Payload.Usage != nil && event.Payload.Usage.Characters != nil {
			characters = event.Payload.Usage.Characters
		}
	}
	cancelTask := func() {
		stop, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
		defer cancel()
		if err := t.send(stop, "finish-task", taskInput(map[string]string{"directive": "cancel"})); err != nil {
			return
		}
		for {
			select {
			case <-stop.Done():
				return
			case f := <-t.frames:
				updateUsage(f.event)
				if f.err != nil || f.event.Header.Event == "task-finished" {
					return
				}
			}
		}
	}
	send := func(text string) error {
		submitted += len([]rune(text))
		return t.send(context.WithoutCancel(ctx), "continue-task", taskInput(map[string]string{"text": text}))
	}
	for _, text := range *sent {
		if err := send(text); err != nil {
			if ctx.Err() != nil {
				cancelTask()
				err = ctx.Err()
			}
			return false, false, err
		}
	}
	audible := false
	for {
		select {
		case <-ctx.Done():
			cancelTask()
			return clauses == nil, audible, ctx.Err()
		case text, ok := <-clauses:
			if !ok {
				clauses = nil
				err = t.send(context.WithoutCancel(ctx), "finish-task", taskInput(nil))
			} else {
				*sent = append(*sent, text)
				err = send(text)
			}
			if err != nil {
				if ctx.Err() != nil {
					cancelTask()
					err = ctx.Err()
				}
				return clauses == nil, audible, err
			}
		case f := <-t.frames:
			updateUsage(f.event)
			if f.err != nil {
				return clauses == nil, audible, f.err
			}
			if f.event.Header.Event == "task-finished" {
				if clauses != nil {
					return false, audible, errDisconnected
				}
				return true, audible, nil
			}
			if len(f.pcm) != 0 && ctx.Err() == nil {
				if len(f.pcm)%2 != 0 {
					return clauses == nil, audible, errors.New("百炼返回的 PCM 音频格式无效")
				}
				audible = true
				emit(Synthesis{PCM: f.pcm, Rate: SpeechSampleRate})
			}
		}
	}
}
