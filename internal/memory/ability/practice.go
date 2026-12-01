package ability

import (
	"context"
	"database/sql"
	"errors"
	"slices"

	"cv/internal/followup"
	"cv/internal/store/sqlitegen"
)

type AbilityQuestionRef struct {
	TargetID      int64 `json:"target_id"`
	SkillID       int64 `json:"skill_id"`
	RubricVersion int64 `json:"rubric_version"`
}

type PracticeSetQuestion struct {
	Text      string              `json:"text"`
	LibraryID int64               `json:"library_id,omitempty"`
	Ability   *AbilityQuestionRef `json:"ability,omitempty"`
	FollowUps []string            `json:"follow_ups,omitempty"`
}

type PracticeInterviewer interface {
	PracticeSet(context.Context, int64, []PracticeSetQuestion, followup.MockOptions) (int64, error)
}

type PracticeResult struct {
	InterviewID int64 `json:"interview_id"`
}

type BaselineQuestion struct {
	PracticeSetQuestion
	TargetName string `json:"target_name"`
	SkillName  string `json:"skill_name"`
}

type BaselineResult struct {
	Questions   []BaselineQuestion `json:"questions"`
	InterviewID int64              `json:"interview_id,omitempty"`
}

func (s *Service) Practice(ctx context.Context, targetID, skillID int64, suggestionID string) (PracticeResult, error) {
	if s.deps.Interview == nil {
		return PracticeResult{}, errors.New("能力练习尚未接入面试服务")
	}
	detail, err := s.Detail(ctx, targetID, skillID)
	if err != nil {
		return PracticeResult{}, err
	}
	for _, suggestion := range detail.Suggestions {
		if suggestion.Kind == "practice" && suggestion.ID == suggestionID && len(suggestion.Questions) > 0 {
			targetID = suggestion.Questions[0].Ability.TargetID
			id, err := s.deps.Interview.PracticeSet(ctx, targetID, suggestion.Questions, followup.MockOptions{MaxFollowUps: 1})
			return PracticeResult{InterviewID: id}, err
		}
	}
	return PracticeResult{}, errors.New("练习建议已变更，请刷新后重试")
}

func (s *Service) ResolveDocument(ctx context.Context, targetID, skillID int64, docKey string) (string, error) {
	detail, err := s.Detail(ctx, targetID, skillID)
	if err != nil {
		return "", err
	}
	doc, found := LookupDocument(docKey)
	if found && slices.ContainsFunc(detail.Suggestions, func(s Suggestion) bool {
		return s.Kind == "document" && s.DocKey == docKey
	}) {
		return doc.URL, nil
	}
	return "", errors.New("该文档已不在当前能力建议中")
}

func (s *Service) Baseline(ctx context.Context, targetID int64, start bool) (BaselineResult, error) {
	out := BaselineResult{Questions: []BaselineQuestion{}}
	clean, err := s.practiceTextCleaner(ctx)
	if err != nil {
		return out, err
	}
	var mainID int64
	now := s.deps.Now()
	err = s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		main, err := resolveTarget(ctx, q, targetID)
		if err != nil {
			return err
		}
		mainID = main.ID
		directions, err := q.AbilityBaselineTargets(ctx, sqlitegen.AbilityBaselineTargetsParams{
			Since: now.AddDate(0, 0, -90).UnixMilli(), NowMs: now.UnixMilli(),
		})
		if err != nil {
			return err
		}
		fallback := len(directions) == 0
		var rows []sqlitegen.LibraryAbilityPracticeQuestionsRow
		if fallback {
			directions = []sqlitegen.AbilityBaselineTargetsRow{{ID: main.ID, Name: main.Name}}
		} else {
			rows, err = q.LibraryAbilityPracticeQuestions(ctx)
			if err != nil {
				return err
			}
		}
		rounds := make([][]BaselineQuestion, 2)
		for _, dir := range directions {
			used := make(map[string]bool)
			target, err := readAssessmentTarget(ctx, q, dir.ID)
			if err != nil {
				return err
			}
			var demand targetDemand
			if !fallback {
				demand, err = readDemand(ctx, q, dir.ID, target, now)
				if err != nil {
					return err
				}
			}
			items := make([]Item, 0, len(target.skills))
			views := make(map[int64]assessedSkill)
			for _, skill := range target.skills {
				if skill.Disabled || skill.RubricVersion <= 0 {
					continue
				}
				view, err := assessmentView(ctx, q, skill, target.snapshot(skill), false)
				if err != nil {
					return err
				}
				views[skill.ID] = view
				fillPriority(&view.item, demand, skill.Key)
				items = append(items, view.item)
			}
			groups := groupsFor(items)
			ranked := slices.Concat(groups[2].Items, groups[0].Items, groups[1].Items)
			for index, item := range ranked[:min(2, len(ranked))] {
				skill := target.skills[skillIndex(target.skills, item.SkillID)]
				rubric, err := loadRubric(ctx, q, skill.ID, skill.RubricVersion)
				if err != nil {
					return err
				}
				grade := nextGrade(item.Grade)
				if grade == "" {
					grade = "A"
				}
				selected := suggestedQuestions(skill, target, views[skill.ID], grade, rubric.Criteria[grade],
					rows, demand, 1, false, clean, used)
				for _, question := range selected {
					rounds[index] = append(rounds[index], BaselineQuestion{
						PracticeSetQuestion: question, TargetName: clean(dir.Name, 80), SkillName: clean(skill.Name, 80),
					})
				}
			}
		}
		out.Questions = append(out.Questions, slices.Concat(rounds...)...)
		return nil
	})
	if err != nil || !start {
		return out, err
	}
	if len(out.Questions) == 0 {
		return out, errors.New("请先确认能力标准，再开始摸底面试")
	}
	if s.deps.Interview == nil {
		return out, errors.New("摸底面试尚未接入面试服务")
	}
	questions := make([]PracticeSetQuestion, 0, len(out.Questions))
	for _, question := range out.Questions {
		questions = append(questions, question.PracticeSetQuestion)
	}
	out.InterviewID, err = s.deps.Interview.PracticeSet(ctx, mainID, questions, followup.MockOptions{MaxMinutes: 20})
	return out, err
}
