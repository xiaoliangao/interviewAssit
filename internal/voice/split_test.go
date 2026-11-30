package voice

import (
	"context"
	"reflect"
	"testing"
	"time"

	"cv/internal/llm"
)

func TestClauseSplitter(t *testing.T) {
	for _, tc := range []struct {
		name   string
		deltas []string
		want   []string
	}{
		{"中文", []string{"你说 Redis", "，", "怎么处理回源。", "最后一段"}, []string{"你说 Redis，", "怎么处理回源。", "最后一段"}},
		{"中英混合", []string{"Redis,", " Kafka？QPS: 1,", "000.5，p99 呢？"}, []string{"Redis,", "Kafka？", "QPS: 1,000.5，", "p99 呢？"}},
		{"空片段", []string{"，。", " ", "结束"}, []string{"结束"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var got []string
			send := func(clause string) { got = append(got, clause) }
			split := clauseSplitter{}
			for _, part := range tc.deltas {
				split.add(part, send)
			}
			split.flush(len(split.pending), send)
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("分段 = %q，期望 %q", got, tc.want)
			}
		})
	}
}

type waitingModel chan context.Context

func (m waitingModel) Stream(ctx context.Context, _ llm.Request, _ llm.Callbacks) error {
	m <- ctx
	<-ctx.Done()
	return ctx.Err()
}

type quietCoach struct{}

func (quietCoach) Next(context.Context, string, string) (string, error) { return "", nil }

func TestSpeculationIsReplacedOnNewSentenceAndReusedOnConfirmation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	m := make(waitingModel, 2)
	run := &session{ctx: ctx}
	s := splitRun{
		run: run, opts: Options{ThinkingPauseMS: 3000, FillerAfterMS: 600}, round: "round",
		model: m, coach: quietCoach{}, redactor: PassThrough{},
		updates: make(chan attemptUpdate, 8), directions: make(chan directionResult, 1),
	}
	defer s.retire("test")
	s.onRecognition(Recognition{ID: "asr/1", Begin: true, Text: "先使用 Redis。", Final: true})
	first := s.current
	if first == nil || s.quiet == nil || first.timing.ConfirmedMS != 0 {
		t.Fatal("句末应预先生成，页面继续等待")
	}
	firstCtx := <-m
	s.onRecognition(Recognition{ID: "asr/2", Begin: true})
	if s.current != nil || s.quiet != nil || firstCtx.Err() != context.Canceled {
		t.Fatal("听到新句时应取消预生成和静音定时器")
	}
	s.onRecognition(Recognition{ID: "asr/2", Text: "再用 Kafka。", Final: true})
	second := s.current
	if second == nil || second == first || second.answer != "先使用 Redis。 再用 Kafka。" {
		t.Fatal("续说结束后应带完整回答重新生成")
	}
	at := time.Now().UnixMilli()
	s.onControl(control{kind: "answerDone", at: at})
	if s.current != second || second.timing.SaidDoneMS != at || second.timing.Reason != "button" || s.quiet != nil {
		t.Fatal("主动答完应复用最近的预生成并立即确认")
	}
}

func TestLateFinalAfterManualEndStaysInSameRound(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s := splitRun{
		run: &session{ctx: ctx}, opts: Options{FillerAfterMS: 600}, round: "round",
		model: make(waitingModel, 1), coach: quietCoach{}, redactor: PassThrough{},
		updates: make(chan attemptUpdate, 8), directions: make(chan directionResult, 1),
	}
	defer s.retire("test")
	s.onRecognition(Recognition{ID: "asr/1", Begin: true, Text: "Kafka"})
	s.onControl(control{kind: "answerDone", at: time.Now().UnixMilli()})
	sealed := s.current
	s.onRecognition(Recognition{ID: "asr/1", Final: true, Text: "Kafka 要保证幂等。"})
	if s.current != sealed || sealed.timing.TranscriptFinalMS == 0 || s.draft.text() != "" {
		t.Fatal("迟到的定稿应补到已确认的答复")
	}
}

func TestBargeInStopsTheUtterance(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var stopped StopEvent
	m := make(waitingModel, 1)
	run := &session{ctx: ctx, publish: func(name string, payload any) {
		if name == "voice:stop" {
			stopped = payload.(StopEvent)
		}
	}}
	s := splitRun{
		run: run, opts: Options{ThinkingPauseMS: 3000, FillerAfterMS: 600}, round: "round",
		model: m, coach: quietCoach{}, redactor: PassThrough{},
		updates: make(chan attemptUpdate, 8), directions: make(chan directionResult, 1),
	}
	s.onRecognition(Recognition{ID: "asr/1", Begin: true, Text: "Kafka。", Final: true})
	a := s.current
	modelCtx := <-m
	update := attemptUpdate{id: a.id, kind: "audio", audio: Synthesis{PCM: []byte{0, 0}, Rate: SpeechSampleRate}}
	if err := s.onUpdate(update); err != nil || a.playing {
		t.Fatal("预生成不得在答完前播放")
	}
	s.confirm("silence", 0)
	if !a.playing {
		t.Fatal("确认答完后应立即提交已缓冲的音频")
	}
	s.onRecognition(Recognition{ID: "asr/2", Begin: true})
	if stopped.UtteranceID != a.utter || stopped.Reason != "user-speaking" || modelCtx.Err() != context.Canceled {
		t.Fatal("用户重新开口应停播并取消模型")
	}
}
