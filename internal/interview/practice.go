package interview

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"

	"cv/internal/followup"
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
	return s.prepare(ctx, opts, &practiceQuestion{
		Text: question.Text, LibraryID: question.ID, Verbatim: true, candidateClaims: question.Claims,
	})
}
