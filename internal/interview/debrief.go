package interview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"cv/internal/followup"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/memory/ability"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const (
	ReviewClear   = "回答清晰"
	ReviewVague   = "回答含糊"
	ReviewUnasked = "未涉及"
)

type ExperienceReview struct {
	ExperienceID int64  `json:"experience_id"`
	Experience   string `json:"experience"`
	Status       string `json:"status"`
	Questions    int    `json:"questions"`
	Gap          string `json:"gap,omitempty"`
}

type QuestionReview struct {
	Index         int                 `json:"index"`
	Turn          int                 `json:"turn"`
	ExperienceID  int64               `json:"experience_id,omitempty"`
	ClaimCode     string              `json:"claim_code,omitempty"`
	LibraryID     int64               `json:"library_id,omitempty"`
	Question      string              `json:"question"`
	Answer        string              `json:"answer"`
	Gap           string              `json:"gap,omitempty"`
	Weak          bool                `json:"weak,omitempty"`
	AnswerVerdict string              `json:"answer_verdict,omitempty"`
	AnswerQuote   string              `json:"answer_quote"`
	Ability       *AbilityQuestionRef `json:"ability,omitempty"`
}

type AbilityQuestionRef = ability.AbilityQuestionRef

type Review struct {
	InterviewID   int64              `json:"interview_id"`
	Experiences   []ExperienceReview `json:"experiences"`
	Questions     []QuestionReview   `json:"questions"`
	Facts         []ClaimCard        `json:"facts"`
	ProposalID    int64              `json:"proposal_id,omitempty"`
	Model         string             `json:"model"`
	PromptVersion string             `json:"prompt_version"`
}

type debriefParams struct {
	InterviewID int64 `json:"interview_id"`
}

func decodeReview(raw string) (*Review, error) {
	var review Review
	if err := json.Unmarshal([]byte(raw), &review); err != nil {
		return nil, err
	}
	return &review, nil
}

func (s *Service) Review(ctx context.Context, id int64) (*Review, error) {
	row, err := s.row(ctx, id)
	if err != nil || !row.Review.Valid {
		return nil, err
	}
	return decodeReview(row.Review.String)
}

func (s *Service) Practice(ctx context.Context, id int64, index int, opts followup.MockOptions) (int64, error) {
	row, err := s.row(ctx, id)
	if err != nil {
		return 0, err
	}
	if !row.Review.Valid {
		return 0, errors.New("这场面试尚未生成复盘")
	}
	review, err := decodeReview(row.Review.String)
	if err != nil {
		return 0, err
	}
	for _, q := range review.Questions {
		if q.Index == index {
			opts.ApplicationID = store.Int64Ptr(row.ApplicationID)
			return s.prepare(ctx, opts, 0, &practiceQuestion{Text: q.Question, ExperienceID: q.ExperienceID, ClaimCode: q.ClaimCode, LibraryID: q.LibraryID})
		}
	}
	return 0, errors.New("复盘中没有这道题")
}

func engagedQuestions(state mockState, transcript Transcript) []QuestionReview {
	questions := []QuestionReview{}
	byTurn := make(map[int]visit)
	for _, v := range state.Visits {
		byTurn[v.Turn] = v
	}
	lines := transcript.Lines
	if state.VoiceOpening != nil {
		// 记录保留接收顺序，复盘按问答归属处理迟到的快嘴转写。
		lines = slices.Clone(lines)
		slices.SortStableFunc(lines, func(a, b SpokenLine) int {
			if a.Turn != b.Turn {
				return a.Turn - b.Turn
			}
			return strings.Compare(a.Speaker, b.Speaker)
		})
	}
	var lastTurn int
	for _, line := range lines {
		if line.Transition {
			continue
		}
		if line.Speaker == "candidate" {
			if len(questions) > 0 && line.Turn > lastTurn {
				q := &questions[len(questions)-1]
				q.Answer = combineQuotes(q.Answer, line.Text)
			}
			continue
		}
		v, ok := byTurn[line.Turn]
		if !ok {
			continue
		}
		if line.Turn != lastTurn {
			lastTurn = line.Turn
			questions = append(questions, QuestionReview{Index: len(questions), Turn: v.Turn,
				ExperienceID: v.ExperienceID, ClaimCode: v.ClaimCode, LibraryID: v.LibraryID, Ability: v.Ability,
				AnswerVerdict: "unassessed"})
		}
		q := &questions[len(questions)-1]
		q.Question = combineQuotes(q.Question, line.Text)
	}
	return questions
}

func combineQuotes(existing, next string) string {
	if existing == "" {
		return next
	}
	return existing + "\n" + next
}

type modelReview struct {
	Experiences []struct {
		ExperienceID int64  `json:"experience_id"`
		Status       string `json:"status"`
		Gap          string `json:"gap"`
	} `json:"experiences"`
	Questions []struct {
		Index         int    `json:"index"`
		Gap           string `json:"gap"`
		Weak          bool   `json:"weak"`
		AnswerVerdict string `json:"answer_verdict"`
		AnswerQuote   string `json:"answer_quote"`
	} `json:"questions"`
	Facts []modelFact `json:"facts"`
}

func (s *Service) runDebrief(ctx context.Context, task tasks.Task) error {
	var in debriefParams
	if err := json.Unmarshal([]byte(task.Params), &in); err != nil || in.InterviewID <= 0 {
		return errors.New("面试复盘任务参数无效")
	}
	row, err := s.row(ctx, in.InterviewID)
	if err != nil || row.Review.Valid {
		return err
	}
	if !row.EndedAt.Valid {
		return errors.New("面试仍未结束")
	}
	state, err := mock(row)
	if err != nil {
		return err
	}
	transcript, err := s.readTranscript(row)
	if err != nil {
		return err
	}
	m, err := s.loadMaterial(ctx, row.ApplicationID.Int64, &state.Source)
	if err != nil {
		return err
	}
	var history []HistoryItem
	var own *followup.Recap
	if state.Practice == nil || len(state.Practice.Questions) == 0 {
		history, err = s.history(ctx, row.ApplicationID.Int64, row.ID, row.CreatedAt)
		if err != nil {
			return err
		}
		if row.Recap.Valid {
			own, err = decodeRecap(row.Recap.String)
			if err != nil {
				return err
			}
			own.Answers = nil
		}
	}
	questions := engagedQuestions(state, transcript)
	coverage := coverage(state, 0)
	req, err := modelRequest(llm.TaskDebrief, "debrief-v2", debriefPrompt, debriefSchema,
		redact.Scope{Kind: redact.ScopeInterview, ID: row.ID}, struct {
			Resume     material         `json:"resume"`
			Transcript Transcript       `json:"transcript"`
			Questions  []QuestionReview `json:"questions"`
			Coverage   []CoverageItem   `json:"coverage"`
			Recap      *followup.Recap  `json:"recap,omitempty"`
			Prior      []HistoryItem    `json:"prior_rounds"`
		}{m, transcript, questions, coverage, own, historyForModel(history)})
	if err != nil {
		return err
	}
	req.Call.TaskID, req.Call.TraceID, req.Background = &task.ID, task.TraceID, true
	answer, err := s.deps.Caller.Call(ctx, req)
	if err != nil {
		return err
	}
	var result modelReview
	if err := json.Unmarshal(answer.JSON, &result); err != nil {
		return err
	}
	out := Review{InterviewID: row.ID, Experiences: []ExperienceReview{}, Questions: questions,
		Facts: []ClaimCard{}, Model: modelName(answer.Model), PromptVersion: "debrief-v2"}
	for _, exp := range coverage {
		item := ExperienceReview{ExperienceID: exp.ExperienceID, Experience: exp.Experience, Questions: exp.Questions, Status: ReviewUnasked}
		if exp.Questions > 0 {
			item.Status = ReviewVague
			item.Gap = "未记录足够的回答依据。"
			for _, report := range result.Experiences {
				if report.ExperienceID == exp.ExperienceID && (report.Status == ReviewVague || report.Status == ReviewClear) {
					item.Status, item.Gap = report.Status, report.Gap
					break
				}
			}
		}
		out.Experiences = append(out.Experiences, item)
	}
	var weak []int64
	reports := make(map[int]int)
	for _, report := range result.Questions {
		reports[report.Index]++
	}
	for _, report := range result.Questions {
		if report.Index < 0 || report.Index >= len(out.Questions) {
			continue
		}
		q := &out.Questions[report.Index]
		q.Gap, q.Weak = report.Gap, report.Weak
		if reports[report.Index] == 1 {
			q.AnswerVerdict, q.AnswerQuote = verifyAnswerVerdict(q.Answer, q.Weak, report.AnswerVerdict, report.AnswerQuote)
		}
		if q.Weak && q.LibraryID > 0 && !slices.Contains(weak, q.LibraryID) {
			weak = append(weak, q.LibraryID)
		}
	}
	if len(weak) > 0 && s.deps.Library != nil {
		if err := s.deps.Library.MarkWeak(ctx, weak); err != nil {
			return err
		}
	}
	quotes := []string{}
	for _, q := range questions {
		quotes = append(quotes, strings.ReplaceAll(q.Answer, "\n", ""))
	}
	for _, line := range transcript.Lines {
		if line.Speaker == "candidate" {
			quotes = append(quotes, line.Text)
		}
	}
	out.Facts, err = s.verifiedFacts(ctx, row, m, result.Facts, quotes, false)
	if err != nil {
		return err
	}
	out.ProposalID, err = s.proposeFacts(ctx, row, task.ID, out.Facts)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(out)
	if err != nil {
		return err
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		err := sqlitegen.New(tx).InterviewSaveReview(ctx, sqlitegen.InterviewSaveReviewParams{
			ID: row.ID, Review: store.NullString(string(raw)), NowMs: s.deps.Now().UnixMilli(),
		})
		return []store.Change{{Table: "interviews", ID: row.ID}}, err
	})
}

func verifyAnswerVerdict(answer string, weak bool, verdict, quote string) (string, string) {
	if strings.TrimSpace(answer) == "" || strings.TrimSpace(quote) == "" ||
		len([]rune(quote)) > 400 || !strings.Contains(answer, quote) {
		return "unassessed", ""
	}
	switch verdict {
	case "correct":
		if !weak {
			return verdict, quote
		}
	case "partial", "incorrect":
		return verdict, quote
	}
	return "unassessed", ""
}

func (s *Service) afterAnswer(parent context.Context, row sqlitegen.Interview, m material, turn int, answer string) {
	s.startBackground(parent, row.ID, 50*time.Second, func(ctx context.Context) {
		current, err := s.row(ctx, row.ID)
		if err != nil || current.EndedAt.Valid {
			return
		}
		state, err := mock(current)
		if err != nil || state.limit(s.deps.Now()) != "" || state.Practice != nil {
			return
		}
		if s.deps.Search != nil && !current.EndedAt.Valid && state.Reason == "" {
			if private, err := s.privateWords(ctx); err == nil {
				s.supplement(row.ID, ctx, answer, private)
			}
		}
		req, err := modelRequest(llm.TaskDebrief, "turn-evidence-v1", evidencePrompt, evidenceSchema,
			redact.Scope{Kind: redact.ScopeInterview, ID: row.ID}, struct {
				Resume material `json:"resume"`
				Answer string   `json:"answer"`
				Latest []visit  `json:"recent_questions"`
			}{m, answer, state.Visits[max(0, len(state.Visits)-4):]})
		if err != nil {
			return
		}
		trace := fmt.Sprintf("%s-evidence-%d", taskTrace(row.ID), turn)
		req.Call.TraceID, req.Call.MaxTokens, req.Background = trace, 300, true
		result, err := s.deps.Caller.Call(ctx, req)
		var response struct {
			Guidance string `json:"guidance"`
		}
		if err == nil {
			err = json.Unmarshal(result.JSON, &response)
		}
		if err != nil || response.Guidance == "" || ctx.Err() != nil {
			return
		}
		save, release := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer release()
		if err := s.updateMock(save, row.ID, true, func(state *mockState) {
			if turn > state.GuidanceTurn {
				state.GuidanceTurn, state.Guidance = turn, response.Guidance
			}
		}); err != nil {
			s.logWarning(save, row.ID, "保存异步面试证据评估失败")
		}
	})
}
