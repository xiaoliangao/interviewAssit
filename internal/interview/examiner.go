package interview

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"cv/internal/core/llmcall"
	"cv/internal/followup"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/store/sqlitegen"
)

type voiceExaminer struct{ *Service }

var _ followup.Examiner = voiceExaminer{}

// Examiner 提供语音开场入口；备面已有同名 Brief 方法。
func (s *Service) Examiner() followup.Examiner { return voiceExaminer{s} }

type voiceOpening struct {
	Outline followup.Outline `json:"outline"`
	Visit   visit            `json:"visit"`
}

type voiceExam struct {
	AnswerTurn int              `json:"answer_turn"`
	Outline    followup.Outline `json:"outline"`
}

const (
	examinerInputTokens  = 20_000
	examinerOutputTokens = 512
)

func interviewScope(id int64) redact.Scope {
	return redact.Scope{Kind: redact.ScopeInterview, ID: id}
}

func (s *Service) voiceState(ctx context.Context, id int64) (sqlitegen.Interview, mockState, error) {
	row, err := s.row(ctx, id)
	if err != nil {
		return row, mockState{}, err
	}
	state, err := mock(row)
	if err == nil && (row.EndedAt.Valid || state.Options.Mode != "voice") {
		err = errors.New("这场面试已结束或已切换到文字")
	}
	return row, state, err
}

// VoiceLimit 让语音调度在仅用问题池时也能读取合计上限。
func (s *Service) VoiceLimit(ctx context.Context, id int64) (string, error) {
	_, state, err := s.voiceState(ctx, id)
	if err != nil {
		return "", err
	}
	return state.limit(s.deps.Now()), nil
}

func (v voiceExaminer) Brief(ctx context.Context, id int64) (followup.Brief, error) {
	lock := lockFor(v.Service, id)
	lock.Lock()
	defer lock.Unlock()
	row, state, err := v.voiceState(ctx, id)
	if err != nil {
		return followup.Brief{}, err
	}
	m, err := v.loadMaterial(ctx, row.ApplicationID.Int64, &state.Source)
	if err != nil {
		return followup.Brief{}, err
	}
	mask, err := v.deps.Caller.Session(ctx, interviewScope(id))
	if err != nil {
		return followup.Brief{}, err
	}
	resume, err := maskedResume(ctx, mask, m.Lines)
	if err != nil {
		return followup.Brief{}, err
	}
	raw, err := json.Marshal(resume)
	if err != nil {
		return followup.Brief{}, err
	}
	round := strings.TrimSpace(row.Round.String)
	if round == "" {
		round = "模拟面试"
	}
	role, err := mask.Mask(ctx, strings.Join(slices.DeleteFunc([]string{m.Job.Company, m.Job.Title, round},
		func(s string) bool { return strings.TrimSpace(s) == "" }), " · "))
	if err != nil {
		return followup.Brief{}, err
	}
	brief := followup.Brief{Role: role, Resume: string(raw), Pool: []string{}, MaxMinutes: state.Options.MaxMinutes}
	for _, q := range state.Pool {
		text, err := mask.Mask(ctx, q.Text)
		if err != nil {
			return followup.Brief{}, err
		}
		brief.Pool = append(brief.Pool, text)
	}
	opening := state.VoiceOpening
	if opening == nil {
		outline, plan := chooseOpening(state, resume, brief.Pool)
		if state.Practice != nil {
			outline.Ask, err = mask.Mask(ctx, outline.Ask)
			if err != nil {
				return followup.Brief{}, err
			}
		}
		opening = &voiceOpening{Outline: outline, Visit: plan}
	}
	brief.Opening = opening.Outline
	if v.deps.Log != nil {
		raw, err := json.Marshal(brief)
		if err != nil {
			return followup.Brief{}, err
		}
		if err := v.deps.Log.Log(ctx, taskTrace(id), slog.LevelInfo, "实时语音开场请求 "+string(raw)); err != nil {
			return followup.Brief{}, err
		}
	}
	if v.deps.RecordVoiceBrief != nil {
		if err := v.deps.RecordVoiceBrief(ctx, brief); err != nil {
			return followup.Brief{}, err
		}
	}
	if state.VoiceOpening == nil {
		state.VoiceOpening = opening
		if err := v.writeMock(ctx, id, state); err != nil {
			return followup.Brief{}, err
		}
	}
	return brief, nil
}

func chooseOpening(state mockState, lines []resumeLine, pool []string) (followup.Outline, visit) {
	plan := visit{Turn: 1, Action: "new"}
	if practice := state.Practice; practice != nil {
		plan.ExperienceID, plan.ClaimCode, plan.LibraryID = practice.ExperienceID, practice.ClaimCode, practice.LibraryID
		return followup.Outline{Ask: practice.Text}, plan
	}
	for _, line := range lines {
		if slices.ContainsFunc(state.Visits, func(v visit) bool { return v.ExperienceID == line.ExperienceID }) {
			continue
		}
		plan.ExperienceID, plan.ClaimCode = line.ExperienceID, line.Code
		index := slices.IndexFunc(state.Pool, func(q PoolQuestion) bool {
			return q.Technology != "" && strings.Contains(strings.ToLower(line.Text), strings.ToLower(q.Technology))
		})
		if index >= 0 {
			plan.LibraryID, plan.PoolIndex = state.Pool[index].LibraryID, &index
			return followup.Outline{Ask: pool[index]}, plan
		}
		subject := line.Experience
		if subject == "" {
			subject = line.Text
		}
		return followup.Outline{Ask: "围绕「" + subject + "」问候选人亲手做了什么、怎样验证结果。"}, plan
	}
	if len(pool) > 0 {
		index := 0
		plan.LibraryID, plan.PoolIndex = state.Pool[index].LibraryID, &index
		return followup.Outline{Ask: pool[index]}, plan
	}
	return followup.Outline{}, plan
}

func (s *Service) Heard(ctx context.Context, id int64, line followup.Line, voiceCost int64) error {
	lock := lockFor(s, id)
	lock.Lock()
	defer lock.Unlock()
	row, state, err := s.voiceState(ctx, id)
	if err != nil {
		return err
	}
	state.VoiceCost = max(state.VoiceCost, voiceCost)
	now := s.deps.Now().UnixMilli()
	if strings.TrimSpace(line.Text) == "" {
		return s.writeMock(ctx, id, state)
	}
	speaker := "interviewer"
	if line.Who == "you" {
		speaker = "candidate"
	} else if line.Who != "interviewer" {
		return errors.New("语音转写的说话人无效")
	}
	start, end := line.StartMs, line.EndMs
	if start == 0 {
		start = end
	}
	if start == 0 {
		start = now
	}
	if end == 0 {
		end = start
	}
	if start < 0 || end < start {
		return errors.New("语音转写的起止时间无效")
	}
	transcript, err := s.readTranscript(row)
	if err != nil {
		return err
	}
	if state.StartsAt == 0 {
		state.StartsAt = now
	}
	turn := max(1, state.NextTurn)
	if n := len(transcript.Lines); n > 0 {
		turn = max(turn, transcript.Lines[n-1].Turn)
		if speaker == "candidate" {
			turn++
		}
	}
	state.NextTurn = turn
	entry := SpokenLine{Speaker: speaker, StartMs: start, EndMs: end, Text: line.Text,
		Turn: turn, Index: len(transcript.Lines), Interrupted: line.Interrupted}
	if speaker == "interviewer" {
		entry.Transition = isVoiceTransition(line.Text)
		answer := latestVoiceAnswer(transcript)
		if !entry.Transition && answer.Turn == turn && turn > 1 && start < answer.StartMs {
			// 快嘴可能在候选人开始说话后才交出被打断的问题。
			entry.Turn--
		}
		if !entry.Transition && state.Reason == "" {
			switch {
			case entry.Turn == 1 && state.VoiceOpening != nil:
				recordVisit(&state, state.VoiceOpening.Visit)
			default:
				recordVoicePoolVisit(&state, entry.Turn, line.Text)
			}
		}
	}
	transcript.Lines = append(transcript.Lines, entry)
	if err := s.writeTranscript(transcript); err != nil {
		return err
	}
	return s.writeMock(ctx, id, state)
}

func oralText(text string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || unicode.IsPunct(r) {
			return -1
		}
		return unicode.ToLower(r)
	}, text)
}

func isVoiceTransition(text string) bool {
	switch oralText(text) {
	case "嗯明白", "好的我想一下":
		return true
	}
	return false
}

func recordVoicePoolVisit(state *mockState, turn int, text string) {
	// 模型超时后，快嘴的兜底题只能按实际转写匹配池题。
	if slices.ContainsFunc(state.Visits, func(v visit) bool { return v.Turn == turn }) {
		return
	}
	spoken := oralText(text)
	for i, q := range state.Pool {
		if question := oralText(q.Text); question != "" && strings.Contains(spoken, question) {
			recordVisit(state, visit{Turn: turn, Action: "new", LibraryID: q.LibraryID, PoolIndex: &i})
			return
		}
	}
	// 口语转述可能无法精确命中，复盘仍需要实际问句。
	recordVisit(state, visit{Turn: turn, Action: "new"})
}

func latestVoiceAnswer(transcript Transcript) SpokenLine {
	for i := len(transcript.Lines) - 1; i >= 0; i-- {
		if transcript.Lines[i].Speaker == "candidate" {
			return transcript.Lines[i]
		}
	}
	return SpokenLine{}
}

type examinerResult struct {
	Gaps      []string `json:"gaps"`
	Ask       string   `json:"ask"`
	Action    string   `json:"action"`
	ClaimCode string   `json:"claim_code"`
	PoolIndex int      `json:"pool_index"`
}

func (s *Service) Examine(ctx context.Context, id int64) (followup.Outline, error) {
	s.mu.Lock()
	if s.examining[id] || s.active[id] != nil || s.ending[id] {
		s.mu.Unlock()
		return followup.Outline{}, ErrTurnInProgress
	}
	s.examining[id] = true
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.examining, id)
		s.mu.Unlock()
	}()

	lock := lockFor(s, id)
	lock.Lock()
	row, state, err := s.voiceState(ctx, id)
	if err != nil {
		lock.Unlock()
		return followup.Outline{}, err
	}
	transcript, err := s.readTranscript(row)
	if err != nil {
		lock.Unlock()
		return followup.Outline{}, err
	}
	answer := latestVoiceAnswer(transcript)
	var number int
	for _, line := range transcript.Lines {
		if line.Speaker == "candidate" {
			number++
		}
	}
	reason := state.Reason
	if reason == "" {
		reason = state.limit(s.deps.Now())
	}
	if reason == "" && state.Practice != nil && answer.Turn > 0 {
		reason = "finished"
	}
	if reason != "" {
		if state.Reason != reason {
			state.Reason = reason
			err = s.writeMock(ctx, id, state)
		}
		lock.Unlock()
		return closingOutline(number, reason), err
	}
	lock.Unlock()
	if number == 0 {
		return followup.Outline{}, errors.New("还没有可供主考官分析的回答")
	}
	if n := len(state.VoiceExams); n > 0 && state.VoiceExams[n-1].AnswerTurn == answer.Turn {
		return state.VoiceExams[n-1].Outline, ctx.Err()
	}

	remaining := time.Duration(state.Options.MaxMinutes)*time.Minute - s.deps.Now().Sub(time.UnixMilli(state.StartsAt))
	runCtx, cancel := context.WithTimeout(ctx, remaining)
	defer cancel()
	trace := taskTrace(id) + "-examiner-" + rand.Text()
	outline, plan, cost, callErr := s.askExaminer(runCtx, row, state, transcript, answer, number, remaining, trace)
	return s.finishExam(ctx, id, answer.Turn, outline, plan, trace, cost, runCtx.Err(), callErr)
}

func (s *Service) askExaminer(ctx context.Context, row sqlitegen.Interview, state mockState, transcript Transcript, answer SpokenLine,
	number int, remaining time.Duration, trace string) (followup.Outline, visit, *int64, error) {
	outline := followup.Outline{Turn: number}
	m, err := s.loadMaterial(ctx, row.ApplicationID.Int64, &state.Source)
	if err != nil {
		return outline, visit{}, nil, err
	}
	scope := interviewScope(row.ID)
	mask, err := s.deps.Caller.Session(ctx, scope)
	if err != nil {
		return outline, visit{}, nil, err
	}
	input, err := buildExaminerInput(ctx, mask, m.Lines, state, transcript, answer.Turn, remaining, number)
	if err != nil {
		return outline, visit{}, nil, err
	}
	req, err := modelRequest(llm.TaskExaminer, "examiner-v1", examinerPrompt, examinerSchema, scope, input)
	if err != nil {
		return outline, visit{}, nil, err
	}
	req.Call.TraceID, req.Call.MaxTokens, req.Background = trace, examinerOutputTokens, true
	response, err := s.deps.Caller.Call(ctx, req)
	cost := response.CostMicroCNY
	if err != nil {
		return outline, visit{}, cost, err
	}
	var result examinerResult
	masked := llm.ProviderResponse{Message: response.Masked}.Text()
	if err := json.Unmarshal([]byte(masked), &result); err != nil {
		return outline, visit{}, cost, errors.New("主考官没有给出有效提纲")
	}
	plan, ask, err := examinerVisit(result, input, answer.Turn, m.Lines, state)
	if err != nil {
		return outline, visit{}, cost, err
	}
	outline.Ask, err = mask.Mask(ctx, ask)
	if err != nil {
		return outline, visit{}, cost, err
	}
	for _, gap := range result.Gaps {
		gap, err := mask.Mask(ctx, gap)
		if err != nil {
			return outline, visit{}, cost, err
		}
		outline.Gaps = append(outline.Gaps, gap)
	}
	if plan.Action == "finish" {
		outline.Finish, outline.Reason = true, "finished"
	}
	return outline, plan, cost, nil
}

func examinerVisit(result examinerResult, input examinerInput, turn int, lines []resumeLine, state mockState) (visit, string, error) {
	code, action, ask := result.ClaimCode, result.Action, strings.TrimSpace(result.Ask)
	var poolIndex *int
	var libraryID int64
	switch action {
	case "finish":
		return visit{Turn: turn, Action: "finish"}, closingOutline(0, "finished").Ask, nil
	case "pool":
		index := result.PoolIndex
		if !slices.ContainsFunc(input.Pool, func(q examinerQuestion) bool { return q.Index == index && !q.Asked }) {
			return visit{}, "", errors.New("主考官选了不可用的池题")
		}
		poolIndex, libraryID = &index, state.Pool[index].LibraryID
		code, action, ask = "-", "new", state.Pool[index].Text
	case "followup", "new":
		index := slices.IndexFunc(input.Resume.Lines, func(line resumeLine) bool { return line.Code == code })
		if index < 0 {
			return visit{}, "", errors.New("主考官指向了提纲中不存在的经历")
		}
		id := input.Resume.Lines[index].ExperienceID
		if action == "followup" && !slices.ContainsFunc(lines, func(line resumeLine) bool {
			return line.Code == input.CurrentClaim && line.ExperienceID == id
		}) {
			return visit{}, "", errors.New("主考官的追问没有针对当前经历")
		}
		if action == "new" && slices.ContainsFunc(state.Visits, func(v visit) bool { return v.ExperienceID == id }) {
			return visit{}, "", errors.New("主考官选择了已经问过的经历")
		}
	default:
		return visit{}, "", errors.New("主考官没有选择有效的提问动作")
	}
	if ask == "" {
		return visit{}, "", errors.New("主考官没有给出下一问")
	}
	plan, _, err := parseVisit("【"+code+" "+action+" "+strconv.FormatInt(libraryID, 10)+"】", turn, lines, state)
	plan.PoolIndex = poolIndex
	return plan, ask, err
}

func (s *Service) finishExam(ctx context.Context, id int64, answerTurn int, outline followup.Outline, plan visit,
	trace string, cost *int64, runErr, callErr error) (followup.Outline, error) {
	save, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	billed := s.billed(save, trace, cost)
	lock := lockFor(s, id)
	lock.Lock()
	defer lock.Unlock()
	row, err := s.row(save, id)
	if err != nil {
		return followup.Outline{}, errors.Join(callErr, err)
	}
	state, err := mock(row)
	if err != nil {
		return followup.Outline{}, errors.Join(callErr, err)
	}
	state.ModelCost = addCost(state.ModelCost, billed)
	billingOnly := state
	s.mu.Lock()
	ending := s.ending[id]
	s.mu.Unlock()

	// 费用和提纲分别接受取消；事务被取消时退回只记账。
	if ctx.Err() != nil || row.EndedAt.Valid || ending || state.Options.Mode != "voice" || state.NextTurn != answerTurn {
		if billed != 0 {
			err = s.writeMock(save, id, billingOnly)
		}
		if ctx.Err() != nil {
			return followup.Outline{}, errors.Join(ctx.Err(), callErr, err)
		}
		return followup.Outline{}, errors.Join(errors.New("这段回答的主考官结果已过期"), callErr, err)
	}
	reason := state.limit(s.deps.Now())
	if reason == "" && errors.Is(runErr, context.DeadlineExceeded) {
		reason = "time_limit"
	}
	if reason == "" && errors.Is(callErr, llmcall.ErrBudgetExceeded) {
		reason = "cost_limit"
	}
	if reason != "" {
		outline, plan, callErr = closingOutline(outline.Turn, reason), visit{}, nil
	}
	if callErr != nil {
		if billed != 0 {
			err = s.writeMock(save, id, billingOnly)
		}
		return followup.Outline{}, errors.Join(callErr, err)
	}
	state.VoiceExams = append(state.VoiceExams, voiceExam{AnswerTurn: answerTurn, Outline: outline})
	if outline.Finish {
		state.Reason = outline.Reason
	} else {
		recordVisit(&state, plan)
		state.GuidanceTurn = answerTurn
		state.Guidance = strings.Join(append(slices.Clone(outline.Gaps), outline.Ask), "\n")
	}
	if err := s.writeMock(ctx, id, state); err != nil {
		if billed != 0 {
			err = errors.Join(err, s.writeMock(save, id, billingOnly))
		}
		return followup.Outline{}, err
	}
	return outline, nil
}

func closingOutline(turn int, reason string) followup.Outline {
	return followup.Outline{Turn: turn, Ask: "简短感谢候选人并结束面试。", Finish: true, Reason: reason}
}
