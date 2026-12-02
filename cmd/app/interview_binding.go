package main

import (
	"context"

	"github.com/egoist/mygo"

	"cv/internal/followup"
	"cv/internal/interview"
)

// ---- 备面与文字模拟面试（I） ----

// interviewSentence 是文字模拟里面试官一句一句出来（Turn 还没返回就先显示）。
type InterviewSentence struct {
	InterviewID int64 `json:"interview_id"`
	followup.Sentence
}

var interviewSentence = mygo.NewEvent[InterviewSentence]("interview:sentence")

type InterviewsBinding struct{ c *core }

func (b InterviewsBinding) s() (*interview.Service, error) {
	if b.c.Interview == nil {
		return nil, errNotReady
	}
	return b.c.Interview, nil
}

func (b InterviewsBinding) Upcoming(ctx context.Context, fromMs, untilMs int64) ([]interview.ScheduleItem, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	out, err := s.Upcoming(ctx, fromMs, untilMs)
	if out == nil {
		out = []interview.ScheduleItem{}
	}
	return out, err
}

func (b InterviewsBinding) EnqueueBrief(ctx context.Context, applicationID int64, interviewID *int64) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.EnqueueBrief(ctx, applicationID, interviewID)
}

func (b InterviewsBinding) Brief(ctx context.Context, applicationID int64) (*interview.Brief, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	return s.Brief(ctx, applicationID)
}

func (b InterviewsBinding) Consistency(ctx context.Context, applicationID int64) ([]interview.Difference, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	out, err := s.Consistency(ctx, applicationID)
	if out == nil {
		out = []interview.Difference{}
	}
	return out, err
}

func (b InterviewsBinding) Prepare(ctx context.Context, opts followup.MockOptions) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.Prepare(ctx, opts)
}

// Turn 交一段打字回答（空回答开场）；面试官的句子边出边发 interview:sentence。
func (b InterviewsBinding) Turn(ctx context.Context, id int64, answer followup.Answer) (followup.TurnResult, error) {
	s, err := b.s()
	if err != nil {
		return followup.TurnResult{}, err
	}
	return s.Turn(ctx, id, answer, func(sentence followup.Sentence) error {
		_ = interviewSentence.Broadcast(InterviewSentence{InterviewID: id, Sentence: sentence})
		return nil
	})
}

func (b InterviewsBinding) SwitchToText(ctx context.Context, id int64) error {
	s, err := b.s()
	if err != nil {
		return err
	}
	return s.SwitchToText(ctx, id)
}

func (b InterviewsBinding) Coverage(ctx context.Context, id int64) ([]interview.CoverageItem, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	out, err := s.Coverage(ctx, id)
	if out == nil {
		out = []interview.CoverageItem{}
	}
	return out, err
}

func (b InterviewsBinding) End(ctx context.Context, id int64, reason string) error {
	s, err := b.s()
	if err != nil {
		return err
	}
	return s.End(ctx, id, reason)
}

func (b InterviewsBinding) Transcript(ctx context.Context, id int64) (interview.Transcript, error) {
	s, err := b.s()
	if err != nil {
		return interview.Transcript{}, err
	}
	return s.Transcript(ctx, id)
}

func (b InterviewsBinding) Review(ctx context.Context, id int64) (*interview.Review, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	return s.Review(ctx, id)
}

func (b InterviewsBinding) Practice(ctx context.Context, id int64, index int, opts followup.MockOptions) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.Practice(ctx, id, index, opts)
}

// PracticeQuestion 是面经题目页的「练习此题」：用题库里这道题开一场单题练习。
func (b InterviewsBinding) PracticeQuestion(ctx context.Context, applicationID, questionID int64, opts followup.MockOptions) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.PracticeQuestion(ctx, applicationID, questionID, opts)
}

// Mocks 是面试页「模拟记录」：新到旧。
func (b InterviewsBinding) Mocks(ctx context.Context) ([]interview.MockRecord, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	out, err := s.Mocks(ctx)
	if out == nil {
		out = []interview.MockRecord{}
	}
	return out, err
}

func (b InterviewsBinding) SaveRecap(ctx context.Context, id int64, recap followup.Recap) error {
	s, err := b.s()
	if err != nil {
		return err
	}
	return s.SaveRecap(ctx, id, recap)
}

func (b InterviewsBinding) Recap(ctx context.Context, id int64) (*followup.Recap, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	return s.Recap(ctx, id)
}

func (b InterviewsBinding) CaptureFact(ctx context.Context, id int64, claimCode, quote string) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.CaptureFact(ctx, id, claimCode, quote)
}
