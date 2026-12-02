package interview

import (
	"context"
	"crypto/rand"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"

	"cv/internal/followup"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/store/sqlitegen"
)

func (s *Service) beginTurn(ctx context.Context, id int64, answer followup.Answer) (sqlitegen.Interview, mockState, *activeTurn, followup.TurnResult, error) {
	lock := lockFor(s, id)
	lock.Lock()
	defer lock.Unlock()
	row, err := s.row(ctx, id)
	if err != nil {
		return row, mockState{}, nil, followup.TurnResult{}, err
	}
	state, err := mock(row)
	if err != nil {
		return row, state, nil, followup.TurnResult{}, err
	}
	s.mu.Lock()
	active := s.active[id] != nil || s.ending[id]
	s.mu.Unlock()
	if active {
		return row, state, nil, followup.TurnResult{}, ErrTurnInProgress
	}
	now := s.deps.Now()
	if state.StartsAt == 0 {
		state.StartsAt = now.UnixMilli()
	}
	reason := state.Reason
	if reason == "" {
		reason = state.limit(now)
	}
	if reason == "" && row.EndedAt.Valid {
		reason = "finished"
	}
	if reason != "" {
		state.Reason = reason
		err := s.writeMock(ctx, id, state)
		return row, state, nil, followup.TurnResult{Turn: state.NextTurn, Done: true, Reason: reason}, err
	}
	state.NextTurn++
	if err := s.writeMock(ctx, id, state); err != nil {
		return row, state, nil, followup.TurnResult{}, err
	}
	t := &activeTurn{number: state.NextTurn, mode: state.Options.Mode, partial: answer.Partial, played: make(map[int]bool)}
	s.mu.Lock()
	s.active[id] = t
	if t.mode == "voice" && !t.partial {
		if s.voice[id] == nil {
			s.voice[id] = make(map[int]*activeTurn)
		}
		s.voice[id][t.number] = t
		for number := range s.voice[id] {
			if number < t.number-8 {
				delete(s.voice[id], number)
			}
		}
	}
	s.mu.Unlock()
	return row, state, t, followup.TurnResult{Turn: t.number}, nil
}

func (s *Service) Turn(ctx context.Context, id int64, answer followup.Answer, emit func(followup.Sentence) error) (result followup.TurnResult, err error) {
	row, state, turn, result, err := s.beginTurn(ctx, id, answer)
	if err != nil || turn == nil {
		return result, err
	}
	trace := taskTrace(id) + "-turn-" + rand.Text()
	var userLines []SpokenLine
	var evaluation material
	var timedOut bool
	defer func() {
		storeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 8*time.Second)
		defer cancel()
		stop := state.limit(s.deps.Now())
		if timedOut {
			stop = "time_limit"
		}
		accepted := err == nil && ctx.Err() == nil && !turn.partial && stop != "time_limit"
		result, err = s.finishTurn(storeCtx, id, turn, result, userLines, accepted, stop,
			errors.Join(err, ctx.Err()), func() {
				if turn.mode == "text" && state.Practice == nil && len(userLines) > 0 {
					s.afterAnswer(ctx, row, evaluation, turn.number, answer.Text)
				}
			})
	}()
	remaining := time.Duration(state.Options.MaxMinutes)*time.Minute - time.Duration(s.deps.Now().UnixMilli()-state.StartsAt)*time.Millisecond
	runCtx, cancel := context.WithTimeout(ctx, remaining)
	defer cancel()

	userLines, err = answerLines(answer, turn.number, s.deps.Now().UnixMilli())
	if err != nil {
		return result, err
	}
	if practice := state.Practice; practice != nil {
		if len(state.Visits) > 0 && len(userLines) == 0 {
			return result, errors.New("请先回答这道练习题")
		}
		plan, text := practice.prompt(len(state.Visits))
		plan.Turn = turn.number
		s.mu.Lock()
		turn.plan = plan
		s.mu.Unlock()
		if practice.Verbatim {
			return result, s.emitLine(runCtx, turn, text, emit)
		}
		for _, line := range splitSentences(text) {
			if err := s.emitLine(runCtx, turn, line, emit); err != nil {
				return result, err
			}
		}
		return result, nil
	}
	m, err := s.loadMaterial(runCtx, row.ApplicationID.Int64, &state.Source)
	if err != nil {
		return result, err
	}
	evaluation = m
	transcript, err := s.readTranscript(row)
	if err != nil {
		return result, err
	}
	req, err := modelRequest(llm.TaskInterviewer, "interviewer-v1", interviewerPrompt, nil,
		redact.Scope{Kind: redact.ScopeInterview, ID: id}, struct {
			Resume       material       `json:"resume"`
			Pool         []PoolQuestion `json:"question_pool"`
			Past         []SpokenLine   `json:"transcript"`
			Answer       []SpokenLine   `json:"answer"`
			Guidance     string         `json:"evidence_guidance,omitempty"`
			Coverage     []CoverageItem `json:"coverage"`
			MaxFollowUps int            `json:"max_follow_ups"`
		}{m, state.Pool, transcript.Lines, userLines, state.Guidance, coverage(state, 0), state.Options.MaxFollowUps})
	if err != nil {
		return result, err
	}
	req.Call.TraceID, req.Call.MaxTokens = trace, 300
	var previousAttempt int
	var header bool
	req.Call.OnSentence = func(sentence llm.Sentence) error {
		if err := runCtx.Err(); err != nil {
			return err
		}
		if sentence.RestoreError != nil {
			return sentence.RestoreError
		}
		if sentence.Attempt != previousAttempt {
			if len(turn.output) > 0 {
				return errors.New("面试官的回应中断，请重试这一轮")
			}
			header, previousAttempt = false, sentence.Attempt
		}
		text := strings.TrimSpace(sentence.Text)
		if !header {
			plan, spoken, err := parseVisit(text, turn.number, m.Lines, state)
			if err != nil {
				return err
			}
			s.mu.Lock()
			turn.plan = plan
			s.mu.Unlock()
			header, text = true, spoken
		}
		if text == "" {
			return nil
		}
		return s.emitLine(runCtx, turn, text, emit)
	}
	_, err = s.deps.Caller.Call(runCtx, req)
	if err == nil && (!header || len(turn.output) == 0) {
		err = errors.New("面试官没有给出完整的问题")
	}
	if runCtx.Err() != nil && ctx.Err() == nil {
		timedOut = true
		return result, context.DeadlineExceeded
	}
	return result, err
}

func (s *Service) emitLine(ctx context.Context, turn *activeTurn, text string, emit func(followup.Sentence) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	now := s.deps.Now().UnixMilli()
	s.mu.Lock()
	index := len(turn.output)
	turn.output = append(turn.output, SpokenLine{Speaker: "interviewer", Turn: turn.number, Index: index, StartMs: now, EndMs: now, Text: text})
	s.mu.Unlock()
	if emit == nil {
		return nil
	}
	return emit(followup.Sentence{Turn: turn.number, Index: index, Text: text})
}

func parseVisit(text string, number int, lines []resumeLine, state mockState) (visit, string, error) {
	header, spoken, found := strings.Cut(text, "】")
	fields := strings.Fields(strings.TrimPrefix(header, "【"))
	if !found || !strings.HasPrefix(header, "【") || len(fields) != 3 {
		return visit{}, "", errors.New("面试官没有给出有效的提问标记")
	}
	plan := visit{Turn: number, Action: fields[1]}
	switch plan.Action {
	case "new", "followup", "finish":
	default:
		return visit{}, "", errors.New("面试官的提问标记无效")
	}
	if fields[0] != "-" {
		for _, line := range lines {
			if line.Code == fields[0] {
				plan.ExperienceID, plan.ClaimCode = line.ExperienceID, line.Code
				break
			}
		}
		if plan.ExperienceID == 0 {
			return visit{}, "", errors.New("面试官指向了简历里不存在的经历要点")
		}
	}
	libraryID, err := strconv.ParseInt(fields[2], 10, 64)
	if err != nil || libraryID < 0 {
		return visit{}, "", errors.New("面试官指向了无效的题库题目")
	}
	if libraryID > 0 {
		if !slices.ContainsFunc(state.Pool, func(q PoolQuestion) bool { return q.LibraryID == libraryID }) {
			return visit{}, "", errors.New("面试官指向了题池之外的题库题目")
		}
		plan.LibraryID = libraryID
	}
	if plan.Action == "finish" {
		plan.ExperienceID, plan.ClaimCode, plan.LibraryID = 0, "", 0
	} else if plan.ExperienceID > 0 {
		followups := 0
		for _, prior := range state.Visits {
			if prior.ExperienceID == plan.ExperienceID {
				if plan.Action == "new" {
					plan.Action = "followup"
				}
				if prior.Action == "followup" {
					followups++
				}
			}
		}
		if plan.Action == "followup" && followups >= state.Options.MaxFollowUps {
			return visit{}, "", errors.New("这段经历已到追问上限，请改问其他经历或结束")
		}
	} else if plan.Action == "followup" {
		return visit{}, "", errors.New("经历追问须标注要点")
	}
	return plan, strings.TrimSpace(strings.TrimLeft(strings.TrimSpace(spoken), "。")), nil
}

func (s *Service) finishTurn(ctx context.Context, id int64, turn *activeTurn, result followup.TurnResult, user []SpokenLine,
	accepted bool, stop string, turnErr error, afterCommit func()) (followup.TurnResult, error) {
	lock := lockFor(s, id)
	lock.Lock()
	defer lock.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.active, id)
		if turn.mode == "voice" && len(turn.output) == len(turn.played) {
			delete(s.voice[id], turn.number)
		}
		s.mu.Unlock()
	}()
	row, err := s.row(ctx, id)
	if err != nil {
		return result, errors.Join(turnErr, err)
	}
	state, err := mock(row)
	if err != nil {
		return result, errors.Join(turnErr, err)
	}
	if accepted && !row.EndedAt.Valid {
		lines := user
		if turn.mode == "text" {
			lines = append(lines, turn.output...)
		}
		if err = s.appendTranscript(row, lines); err == nil && turn.mode == "text" {
			recordVisit(&state, turn.plan)
		}
		if err == nil && turn.plan.Action == "finish" {
			state.Reason = "finished"
		}
	}
	if stop == "" {
		stop = state.limit(s.deps.Now())
	}
	if stop != "" {
		state.Reason = stop
	}
	if state.Reason != "" {
		result.Done, result.Reason = true, state.Reason
		if errors.Is(turnErr, context.DeadlineExceeded) && stop == "time_limit" {
			turnErr = nil
		}
	}
	err = errors.Join(turnErr, err, s.writeMock(ctx, id, state))
	if accepted && err == nil && !row.EndedAt.Valid {
		afterCommit()
	}
	return result, err
}

func recordVisit(state *mockState, plan visit) {
	if plan.Action == "finish" || plan.Action == "" ||
		slices.ContainsFunc(state.Visits, func(v visit) bool { return v.Turn == plan.Turn }) {
		return
	}
	state.Visits = append(state.Visits, plan)
	slices.SortFunc(state.Visits, func(a, b visit) int { return a.Turn - b.Turn })
}
