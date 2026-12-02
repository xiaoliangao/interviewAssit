package main

import (
	"context"

	"cv/internal/library"
)

// ---- 面经与题库（K） ----

type LibraryBinding struct{ c *core }

func (b LibraryBinding) s() (*library.Service, error) {
	if b.c.Library == nil {
		return nil, errNotReady
	}
	return b.c.Library, nil
}

func (b LibraryBinding) Applications(ctx context.Context, targetID int64) ([]library.ApplicationSummary, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	out, err := s.ListApplications(ctx, targetID)
	if out == nil {
		out = []library.ApplicationSummary{}
	}
	return out, err
}

func (b LibraryBinding) Brief(ctx context.Context, applicationID int64) (library.ApplicationBrief, error) {
	s, err := b.s()
	if err != nil {
		return library.ApplicationBrief{}, err
	}
	return s.Brief(ctx, applicationID)
}

func (b LibraryBinding) PersonalNotes(ctx context.Context, applicationID int64) ([]library.PersonalNote, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	out, err := s.PersonalNotes(ctx, applicationID)
	if out == nil {
		out = []library.PersonalNote{}
	}
	return out, err
}

func (b LibraryBinding) ImportPersonal(ctx context.Context, applicationID int64, raw string) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.ImportPersonal(ctx, applicationID, raw)
}

func (b LibraryBinding) Refresh(ctx context.Context, applicationID int64) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.Refresh(ctx, applicationID)
}

func (b LibraryBinding) Question(ctx context.Context, id int64) (library.QuestionDetail, error) {
	s, err := b.s()
	if err != nil {
		return library.QuestionDetail{}, err
	}
	return s.Question(ctx, id)
}

func (b LibraryBinding) Questions(ctx context.Context, filter library.QuestionFilter) ([]library.QuestionDetail, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	out, err := s.ListQuestions(ctx, filter)
	if out == nil {
		out = []library.QuestionDetail{}
	}
	return out, err
}

func (b LibraryBinding) Groups(ctx context.Context) ([]library.QuestionGroup, error) {
	s, err := b.s()
	if err != nil {
		return nil, err
	}
	out, err := s.QuestionGroups(ctx)
	if out == nil {
		out = []library.QuestionGroup{}
	}
	return out, err
}

func (b LibraryBinding) AddQuestion(ctx context.Context, input library.QuestionInput) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.AddQuestion(ctx, input)
}

func (b LibraryBinding) UpdateQuestion(ctx context.Context, id int64, input library.QuestionInput) error {
	s, err := b.s()
	if err != nil {
		return err
	}
	return s.UpdateQuestion(ctx, id, input)
}

func (b LibraryBinding) DeleteQuestion(ctx context.Context, id int64) error {
	s, err := b.s()
	if err != nil {
		return err
	}
	return s.DeleteQuestion(ctx, id)
}

func (b LibraryBinding) MarkWeak(ctx context.Context, ids []int64) error {
	s, err := b.s()
	if err != nil {
		return err
	}
	return s.MarkWeak(ctx, ids)
}

func (b LibraryBinding) AddAnswer(ctx context.Context, input library.AnswerInput) (int64, error) {
	s, err := b.s()
	if err != nil {
		return 0, err
	}
	return s.AddAnswer(ctx, input)
}
