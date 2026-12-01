package interview

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"

	"cv/internal/followup"
	"cv/internal/llm/redact"
	"cv/internal/memory/ability"
	"cv/internal/store/sqlitegen"
)

// PracticeQuestion 直接从题库开一场单题练习。投递编号为零时按当前方向主简历练习。
func (s *Service) PracticeQuestion(ctx context.Context, applicationID, questionID int64, opts followup.MockOptions) (int64, error) {
	if applicationID < 0 || questionID <= 0 {
		return 0, errors.New("投递编号或题目编号无效")
	}
	var question followup.Question
	opts.ApplicationID = nil
	if applicationID > 0 {
		if s.deps.Library == nil {
			return 0, errors.New("面经题库尚未接入")
		}
		// 按题库对该投递的完整筛选结果核对归属，题目不受高频题数量限制。
		questions, err := s.deps.Library.Questions(ctx, applicationID, 0)
		if err != nil {
			return 0, err
		}
		index := slices.IndexFunc(questions, func(q followup.Question) bool { return q.ID == questionID })
		if index < 0 {
			return 0, errors.New("该题目不属于这次投递")
		}
		question = questions[index]
		opts.ApplicationID = &applicationID
	} else {
		err := s.read(ctx, func(q *sqlitegen.Queries) error {
			row, err := q.LibraryQuestion(ctx, questionID)
			if err != nil {
				return err
			}
			question = followup.Question{ID: row.ID, Text: row.Text}
			claims, err := q.LibraryQuestionClaims(ctx, questionID)
			for _, claim := range claims {
				question.Claims = append(question.Claims, claim.Code)
			}
			return err
		})
		if errors.Is(err, sql.ErrNoRows) {
			return 0, errors.New("找不到该题目")
		}
		if err != nil {
			return 0, err
		}
	}
	if strings.TrimSpace(question.Text) == "" {
		return 0, errors.New("这道题没有可练习的题面")
	}
	return s.prepare(ctx, opts, 0, &practiceQuestion{
		Text: question.Text, LibraryID: question.ID, Verbatim: true, candidateClaims: question.Claims,
	})
}

type PracticeSetQuestion = ability.PracticeSetQuestion

// PracticeSet 固定主方向及逐题归属，所有题面和追问均在开场前确定。
func (s *Service) PracticeSet(ctx context.Context, targetID int64, questions []PracticeSetQuestion, opts followup.MockOptions) (int64, error) {
	if targetID <= 0 || len(questions) == 0 || len(questions) > 6 || opts.MaxFollowUps < 0 {
		return 0, errors.New("固定题单或主方向无效")
	}
	private, err := s.privateWords(ctx)
	if err != nil {
		return 0, err
	}
	safe := func(text string) (string, error) {
		text = strings.TrimSpace(redact.MaskForLog(text))
		if text == "" || len([]rune(text)) > 600 || containsPrivate(text, private) {
			return "", errors.New("固定题面为空、过长或包含私人信息")
		}
		return text, nil
	}
	opts.ApplicationID, opts.Mode = nil, "text"
	plan := &practiceQuestion{Verbatim: true, Questions: make([]PracticeSetQuestion, 0, len(questions))}
	for _, question := range questions {
		ref := question.Ability
		if ref == nil || ref.TargetID <= 0 || ref.SkillID <= 0 || ref.RubricVersion <= 0 || question.LibraryID < 0 {
			return 0, errors.New("固定题目缺少有效的能力归属")
		}
		limit := opts.MaxFollowUps
		if limit == 0 {
			limit = 4
		}
		if len(question.FollowUps) > limit {
			return 0, errors.New("固定题目的追问超过上限")
		}
		pinned := *ref
		question.Ability = &pinned
		question.Text, err = safe(question.Text)
		if err != nil {
			return 0, err
		}
		question.FollowUps = slices.Clone(question.FollowUps)
		for i, prompt := range question.FollowUps {
			question.FollowUps[i], err = safe(prompt)
			if err != nil {
				return 0, err
			}
		}
		plan.Questions = append(plan.Questions, question)
	}
	return s.prepare(ctx, opts, targetID, plan)
}

func (p practiceQuestion) prompt(index int) (visit, string) {
	if len(p.Questions) == 0 {
		if index == 0 {
			return visit{Action: "new", ExperienceID: p.ExperienceID, ClaimCode: p.ClaimCode, LibraryID: p.LibraryID}, p.Text
		}
		return visit{Action: "finish"}, "谢谢，这道题练习完毕。"
	}
	for _, question := range p.Questions {
		plan := visit{Action: "new", LibraryID: question.LibraryID, Ability: question.Ability}
		if index == 0 {
			return plan, question.Text
		}
		if index <= len(question.FollowUps) {
			plan.Action = "followup"
			return plan, question.FollowUps[index-1]
		}
		index -= 1 + len(question.FollowUps)
	}
	return visit{Action: "finish"}, "谢谢，练习完毕。"
}

func validatePracticeSet(ctx context.Context, q *sqlitegen.Queries, mainID int64, questions []PracticeSetQuestion) error {
	if _, err := q.ProfileTarget(ctx, mainID); err != nil {
		return err
	}
	byTarget := make(map[int64][]sqlitegen.AbilityTargetSkillsRow)
	for _, question := range questions {
		ref := question.Ability
		rows, loaded := byTarget[ref.TargetID]
		if !loaded {
			if ref.TargetID != mainID {
				if _, err := q.ProfileTarget(ctx, ref.TargetID); err != nil {
					return err
				}
			}
			var err error
			rows, err = q.AbilityTargetSkills(ctx, ref.TargetID)
			if err != nil {
				return err
			}
			byTarget[ref.TargetID] = rows
		}
		if !slices.ContainsFunc(rows, func(row sqlitegen.AbilityTargetSkillsRow) bool {
			return row.SkillID == ref.SkillID && row.RubricVersion == ref.RubricVersion && !row.DisabledAt.Valid
		}) {
			return errors.New("题目的能力标准已变更，请刷新后重试")
		}
		if question.LibraryID > 0 {
			if _, err := q.LibraryQuestion(ctx, question.LibraryID); err != nil {
				if errors.Is(err, sql.ErrNoRows) {
					return errors.New("题库题目已移除，请刷新后重试")
				}
				return err
			}
		}
	}
	return nil
}
