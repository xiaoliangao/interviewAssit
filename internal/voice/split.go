package voice

import (
	"context"
	"encoding/base64"
	"errors"
	"path/filepath"
	"strings"
	"time"

	"cv/internal/llm"
	"cv/internal/llm/chat"
)

type draft struct {
	parts    []string
	partial  string
	end      time.Time
	finalAt  int64
	manualAt int64
}

func (d *draft) text() string {
	finals := strings.Join(d.parts, " ")
	if d.partial == "" {
		return finals
	}
	if finals == "" {
		return d.partial
	}
	return finals + " " + d.partial
}

func (d *draft) observe(rec Recognition, now time.Time) {
	text := strings.TrimSpace(rec.Text)
	if !rec.EndAt.IsZero() {
		d.end = rec.EndAt
	} else if text != "" && !rec.Final {
		d.end = now
	}
	if rec.Final {
		if text == "" {
			text = d.partial
		}
		if text != "" {
			d.parts = append(d.parts, text)
			d.finalAt = now.UnixMilli()
		}
		if d.end.IsZero() {
			d.end = now
		}
		d.partial = ""
	} else if text != "" {
		d.partial = text
	}
}

func (d *draft) holdPartial() {
	if d.partial != "" {
		d.parts = append(d.parts, d.partial)
		d.partial = ""
	}
}

type directionResult struct {
	index int
	text  string
}

type splitRun struct {
	run      *session
	opts     Options
	model    llm.Model
	synth    Synthesizer
	coach    Coach
	redactor Redactor
	question string
	opening  string

	updates    chan attemptUpdate
	directions chan directionResult
	direction  string
	deepIndex  int
	deepSeen   int

	draft      draft
	lastItem   string
	sealedItem string
	round      string
	current    *attempt
	quiet      <-chan time.Time
	fillerDue  <-chan time.Time
	fillerPCM  []byte
	due        bool
}

func (s *Service) runSplit(run *session, opts Options) {
	secrets, err := s.secrets()
	if err != nil {
		run.failure(err, true, "")
		return
	}
	bailian, err := NewBailian(secrets.Bailian)
	if err != nil {
		run.failure(err, true, "")
		return
	}
	model, err := chat.New(secrets.Chat)
	if err != nil {
		run.failure(err, true, "")
		return
	}
	if opts.Model == "" {
		opts.Model = secrets.Chat.Model
	}
	if opts.Model == "" {
		run.failure(errors.New("缺少 chat.model"), true, "")
		return
	}
	if opts.DeepModel == "" {
		opts.DeepModel = opts.Model
	}

	redactor := s.config.Redactor
	question := redactor.Mask(opts.Question)
	terms := make([]string, len(opts.Terms))
	for i, term := range opts.Terms {
		terms[i] = redactor.Mask(term)
	}
	rec := bailian.Recognizer(question, terms, opts.ASRSilenceMS)
	tts := bailian.Synthesizer(opts.Voice)
	coach := s.config.Coach
	if coach == nil {
		coach = modelCoach{run: run, model: model, name: opts.DeepModel}
	}
	current := splitRun{
		run: run, opts: opts, model: model, synth: tts, coach: coach, redactor: redactor,
		question: question, opening: redactor.Mask(opts.Opening),
		round: newID(), updates: make(chan attemptUpdate, 64),
		directions: make(chan directionResult, 8),
	}

	cache := s.config.CacheDir
	if cache == "" && s.config.DataDir != "" {
		cache = filepath.Join(s.config.DataDir, "cache", "voice-filler")
	}
	current.loop(rec, cache)
}

func (s *splitRun) loop(rec Recognizer, cache string) {
	run := s.run
	events := make(chan Recognition, 32)
	errs := make(chan error, 1)
	go func() {
		err := rec.Run(run.ctx, run.audio, func(event Recognition) {
			select {
			case events <- event:
			case <-run.ctx.Done():
			}
		})
		// 错误和转写同队列收尾，确保最后收到的文本会先进入当前回答。
		close(events)
		errs <- err
	}()
	filler := make(chan []byte, 1)
	go func() { filler <- loadFiller(run.ctx, cache, s.opts.Voice, s.synth, run) }()

	defer s.retire("session-ended")
	for {
		select {
		case <-run.ctx.Done():
			return
		case event, ok := <-events:
			if !ok {
				err := <-errs
				if err == nil {
					err = errors.New("转写连接已关闭")
				}
				s.fallback(err)
				return
			}
			s.onRecognition(event)
		case control := <-run.commands:
			s.onControl(control)
		case update := <-s.updates:
			if err := s.onUpdate(update); err != nil {
				s.fallback(err)
				return
			}
		case <-s.quiet:
			s.quiet = nil
			s.confirm("silence", 0)
		case <-s.fillerDue:
			s.fillerDue = nil
			s.due = true
			s.playFiller()
		case s.fillerPCM = <-filler:
			s.playFiller()
		case result := <-s.directions:
			if result.index > s.deepSeen {
				s.deepSeen = result.index
				s.direction = result.text
			}
		}
	}
}

func (s *splitRun) onRecognition(rec Recognition) {
	if rec.Ready {
		s.run.emit("ready", s.run.SessionEvent)
		return
	}
	if rec.Reset {
		s.sealedItem = ""
		s.lastItem = ""
		if s.draft.partial != "" {
			s.draft.holdPartial()
			s.prepare()
			s.quiet = time.After(time.Duration(s.opts.ThinkingPauseMS) * time.Millisecond)
		}
		return
	}
	now := time.Now()
	if rec.Duration > 0 {
		round := s.round
		if rec.ID == s.sealedItem && s.current != nil {
			round = s.current.timing.RoundID
		}
		s.run.emit("usage", UsageEvent{
			SessionEvent: s.run.SessionEvent, RoundID: round, Service: "fun-asr-realtime", Billing: "api",
			Reported: true, DurationSeconds: rec.Duration,
		})
	}
	if rec.ID == s.sealedItem {
		if s.current != nil && rec.Text != "" {
			s.run.transcript(s.current.timing.RoundID, rec.ID, "user", rec.Text, rec.Final)
			if rec.Final {
				s.current.timing.TranscriptFinalMS = now.UnixMilli()
				s.publishTiming()
			}
		}
		return
	}
	if rec.Begin && rec.ID != s.lastItem {
		s.lastItem = rec.ID
		s.retire("user-speaking")
		s.draft.holdPartial()
	}
	s.draft.observe(rec, now)
	if rec.Text != "" {
		s.run.transcript(s.round, rec.ID, "user", rec.Text, rec.Final)
	}
	if s.draft.manualAt != 0 && now.UnixMilli()-s.draft.manualAt > 2000 {
		s.draft.manualAt = 0
	}
	if s.draft.manualAt != 0 && s.draft.text() != "" {
		s.confirm("button", s.draft.manualAt)
	} else if rec.Final && s.draft.text() != "" {
		s.prepare()
		s.quiet = time.After(time.Duration(s.opts.ThinkingPauseMS) * time.Millisecond)
	}
}

func (s *splitRun) onControl(action control) {
	switch action.kind {
	case "answerDone":
		if s.draft.text() != "" {
			s.confirm("button", action.at)
		} else if s.current == nil && (s.lastItem == "" || s.lastItem != s.sealedItem) {
			s.draft.manualAt = action.at
		}
	case "playback":
		a := s.current
		if a != nil && a.utter == action.utterance && a.timing.PlaybackMS == 0 {
			a.timing.PlaybackMS = action.at
			a.timing.PlaybackFiller = a.filler
			s.publishTiming()
		}
	case "playbackDone":
		if s.current != nil && s.current.utter == action.utterance && s.current.ended {
			s.current.playing = false
		}
	}
}

func (s *splitRun) prepare() {
	answer := s.draft.text()
	if answer == "" || (s.current != nil && s.current.answer == answer && s.current.timing.ConfirmedMS == 0) {
		return
	}
	s.retire("replaced")
	ctx, cancel := context.WithCancel(s.run.ctx)
	a := &attempt{
		id: newID(), answer: answer, cancel: cancel, utter: newID(),
		timing: Timing{SessionEvent: s.run.SessionEvent, RoundID: s.round},
	}
	a.timing.UtteranceID = a.utter
	s.current = a
	question := s.question
	if s.opening != "" {
		question += "\n开场材料：\n" + s.opening
	}
	go runAttempt(ctx, s.run, a.id, s.round, answer, question, s.direction, s.opts.Model, s.redactor, s.model, s.synth, s.updates)
}

func (s *splitRun) confirm(reason string, at int64) {
	if s.draft.text() == "" {
		return
	}
	s.prepare()
	a := s.current
	now := time.Now().UnixMilli()
	if at == 0 {
		at = now
		if !s.draft.end.IsZero() {
			at = s.draft.end.UnixMilli()
		}
	}
	a.timing.ConfirmedMS, a.timing.SaidDoneMS = now, at
	a.timing.TranscriptFinalMS, a.timing.Reason = s.draft.finalAt, reason
	s.sealedItem = s.lastItem
	s.draft = draft{}
	s.round = newID()
	s.quiet = nil
	if a.timing.SynthesisFirstMS == 0 {
		s.fillerDue = time.After(time.Duration(s.opts.FillerAfterMS) * time.Millisecond)
	}
	s.publishTiming()
	if a.text != "" {
		s.run.transcript(a.timing.RoundID, a.id, "assistant", s.redactor.Restore(a.text), a.done)
	}
	for _, audio := range a.buffer {
		s.play(audio, false)
	}
	a.buffer, a.bytes = nil, 0
	if a.done {
		s.question = a.text
		s.endAudio()
	}
	s.deepIndex++
	index, direction := s.deepIndex, s.direction
	masked := s.redactor.Mask(a.answer)
	go func() {
		ctx, cancel := context.WithTimeout(s.run.ctx, 90*time.Second)
		defer cancel()
		if text, err := s.coach.Next(ctx, masked, direction); err == nil && text != "" {
			select {
			case s.directions <- directionResult{index: index, text: s.redactor.Mask(text)}:
			case <-s.run.ctx.Done():
			}
		}
	}()
}

func (s *splitRun) onUpdate(update attemptUpdate) error {
	a := s.current
	if a == nil || a.id != update.id {
		return nil
	}
	switch update.kind {
	case "redacted":
		a.timing.RedactionUS = update.redact
	case "first":
		a.timing.ModelFirstMS = update.at
	case "clause":
		a.timing.FirstClauseMS = update.at
	case "text":
		a.text += update.text
		if a.timing.ConfirmedMS != 0 {
			s.run.transcript(a.timing.RoundID, a.id, "assistant", s.redactor.Restore(a.text), false)
		}
	case "audio":
		if update.audio.Restart {
			if a.playing {
				s.run.stopAudio(a.utter, "synthesis-reconnect")
			}
			a.utter, a.seq, a.playing, a.filler = newID(), 0, false, false
			a.timing.UtteranceID = a.utter
			a.timing.SynthesisFirstMS, a.timing.FillerFirstMS, a.timing.PlaybackMS = 0, 0, 0
			a.timing.PlaybackFiller = false
			a.buffer, a.bytes = nil, 0
			break
		}
		if len(update.audio.PCM) == 0 {
			break
		}
		if a.timing.SynthesisFirstMS == 0 {
			a.timing.SynthesisFirstMS = update.at
		}
		if a.timing.ConfirmedMS == 0 {
			a.bytes += len(update.audio.PCM)
			if a.bytes > 2<<20 {
				return errors.New("面试官的待播音频超出缓冲上限")
			}
			a.buffer = append(a.buffer, update.audio)
		} else {
			s.play(update.audio, false)
		}
	case "done":
		a.done = true
		if a.timing.ConfirmedMS != 0 {
			s.question = a.text
			s.run.transcript(a.timing.RoundID, a.id, "assistant", s.redactor.Restore(a.text), true)
			s.endAudio()
		}
	case "failure":
		return update.err
	}
	s.publishTiming()
	return nil
}

func (s *splitRun) playFiller() {
	a := s.current
	if !s.due || len(s.fillerPCM) == 0 || a == nil || a.ended || a.timing.SynthesisFirstMS != 0 || a.timing.FillerFirstMS != 0 {
		return
	}
	a.timing.FillerFirstMS = time.Now().UnixMilli()
	s.play(Synthesis{PCM: s.fillerPCM, Rate: SpeechSampleRate}, true)
	s.publishTiming()
}

func (s *splitRun) play(audio Synthesis, filler bool) {
	a := s.current
	if a.seq == 0 {
		a.filler = filler
	}
	a.playing = true
	s.run.emit("audio", AudioEvent{
		SessionEvent: s.run.SessionEvent, RoundID: a.timing.RoundID, UtteranceID: a.utter, Seq: a.seq,
		PCMBase64: base64.StdEncoding.EncodeToString(audio.PCM), SampleRate: audio.Rate, Filler: filler,
	})
	a.seq++
}

func (s *splitRun) endAudio() {
	a := s.current
	a.ended = true
	s.run.emit("audio", AudioEvent{
		SessionEvent: s.run.SessionEvent, RoundID: a.timing.RoundID, UtteranceID: a.utter, Seq: a.seq,
		SampleRate: SpeechSampleRate, Final: true,
	})
}

func (s *splitRun) publishTiming() {
	if s.current != nil && s.current.timing.ConfirmedMS != 0 {
		s.run.emit("timing", s.current.timing)
	}
}

func (s *splitRun) retire(reason string) {
	s.quiet, s.fillerDue, s.due = nil, nil, false
	if a := s.current; a != nil {
		a.cancel()
		if a.playing {
			s.run.stopAudio(a.utter, reason)
		}
		s.current = nil
	}
}

func (s *splitRun) fallback(err error) {
	transcript := s.draft.text()
	if transcript == "" && s.current != nil {
		transcript = s.current.answer
	}
	s.retire("text-fallback")
	s.run.failure(err, true, transcript)
}
