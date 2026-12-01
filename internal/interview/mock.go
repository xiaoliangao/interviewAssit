package interview

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"cv/internal/followup"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type visit struct {
	Turn         int    `json:"turn"`
	ExperienceID int64  `json:"experience_id,omitempty"`
	ClaimCode    string `json:"claim_code,omitempty"`
	Action       string `json:"action"`
	LibraryID    int64  `json:"library_id,omitempty"`
	PoolIndex    *int   `json:"pool_index,omitempty"`
}

type practiceQuestion struct {
	Text         string `json:"text"`
	ExperienceID int64  `json:"experience_id,omitempty"`
	ClaimCode    string `json:"claim_code,omitempty"`
	LibraryID    int64  `json:"library_id,omitempty"`
	Verbatim     bool   `json:"verbatim,omitempty"`

	candidateClaims []string
}

type mockState struct {
	Options      followup.MockOptions `json:"options"`
	Source       ResumeSource         `json:"source"`
	Experiences  []CoverageItem       `json:"experiences"`
	Pool         []PoolQuestion       `json:"question_pool"`
	Searched     []string             `json:"searched,omitempty"`
	Visits       []visit              `json:"visits,omitempty"`
	StartsAt     int64                `json:"starts_at,omitempty"`
	NextTurn     int                  `json:"next_turn"`
	ModelCost    int64                `json:"model_cost_micro_cny"`
	VoiceCost    int64                `json:"voice_cost_micro_cny"`
	GuidanceTurn int                  `json:"guidance_turn,omitempty"`
	Guidance     string               `json:"guidance,omitempty"`
	Reason       string               `json:"reason,omitempty"`
	Practice     *practiceQuestion    `json:"practice,omitempty"`
	VoiceOpening *voiceOpening        `json:"voice_opening,omitempty"`
	VoiceExams   []voiceExam          `json:"voice_exams,omitempty"`
}

type activeTurn struct {
	number  int
	mode    string
	partial bool
	plan    visit
	output  []SpokenLine
	played  map[int]bool
}

func defaults(opts followup.MockOptions) (followup.MockOptions, error) {
	if opts.Mode == "" {
		opts.Mode = "text"
	}
	if opts.Mode != "text" && opts.Mode != "voice" {
		return opts, errors.New("模拟面试模式无效")
	}
	if opts.MaxMinutes < 0 || int64(opts.MaxMinutes) > int64(math.MaxInt64/int64(time.Minute)) ||
		opts.MaxCostMicroCNY < 0 || opts.MaxFollowUps < 0 || (opts.ApplicationID != nil && *opts.ApplicationID <= 0) {
		return opts, errors.New("模拟面试设置超出范围")
	}
	if opts.MaxMinutes == 0 {
		opts.MaxMinutes = 45
	}
	if opts.MaxCostMicroCNY == 0 {
		opts.MaxCostMicroCNY = 5_000_000
	}
	if opts.MaxFollowUps == 0 {
		opts.MaxFollowUps = 4
	}
	return opts, nil
}

func (s *Service) Prepare(ctx context.Context, opts followup.MockOptions) (int64, error) {
	return s.prepare(ctx, opts, nil)
}

func (s *Service) prepare(ctx context.Context, opts followup.MockOptions, practice *practiceQuestion) (int64, error) {
	opts, err := defaults(opts)
	if err != nil {
		return 0, err
	}
	var appID int64
	if opts.ApplicationID != nil {
		appID = *opts.ApplicationID
	}
	m, err := s.loadMaterial(ctx, appID, nil)
	if err != nil {
		return 0, err
	}
	state := mockState{Options: opts, Source: m.Source, Pool: []PoolQuestion{}, Experiences: []CoverageItem{}, Practice: practice}
	seen := make(map[int64]bool)
	for _, line := range m.Lines {
		if !seen[line.ExperienceID] {
			seen[line.ExperienceID] = true
			state.Experiences = append(state.Experiences, CoverageItem{ExperienceID: line.ExperienceID, Experience: line.Experience})
		}
	}
	if practice != nil {
		for _, code := range practice.candidateClaims {
			index := slices.IndexFunc(m.Lines, func(line resumeLine) bool { return line.Code == code })
			if index >= 0 {
				practice.ClaimCode, practice.ExperienceID = code, m.Lines[index].ExperienceID
				break
			}
		}
		if practice.ExperienceID > 0 && !seen[practice.ExperienceID] {
			state.Experiences = append(state.Experiences, CoverageItem{ExperienceID: practice.ExperienceID})
		}
	} else {
		questions, err := s.libraryQuestions(ctx, appID)
		if err != nil {
			return 0, err
		}
		for _, q := range questions {
			links := []string{}
			for _, link := range q.Sources {
				if sourceURL(link) {
					links = append(links, link)
				}
			}
			state.Pool = append(state.Pool, PoolQuestion{Text: q.Text, LibraryID: q.ID, Sources: links})
		}
	}
	var private []string
	if practice == nil && s.deps.Search != nil {
		private, err = s.privateWords(ctx)
		if err != nil {
			return 0, err
		}
		resumeText := m.Text
		for _, line := range m.Lines {
			resumeText += "\n" + line.Text
		}
		tech := techniques(resumeText, private)
		state.Searched = slices.Clone(tech[:min(4, len(tech))])
	}
	var id int64
	raw, err := json.Marshal(state)
	if err != nil {
		return 0, err
	}
	err = s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		id, err = q.InterviewCreateMock(ctx, sqlitegen.InterviewCreateMockParams{
			ApplicationID: intValue(opts.ApplicationID), Mode: jsonText([]byte(opts.Mode)), Meta: jsonText(raw), NowMs: s.deps.Now().UnixMilli(),
		})
		if err != nil {
			return nil, err
		}
		name := transcriptName(id)
		err = q.InterviewSetTranscript(ctx, sqlitegen.InterviewSetTranscriptParams{ID: id, TranscriptPath: jsonText([]byte(name))})
		return []store.Change{{Table: "interviews", ID: id}}, err
	})
	if err != nil {
		return 0, err
	}
	if practice == nil && s.deps.Search != nil {
		network, cancel := context.WithTimeout(ctx, 45*time.Second)
		pool := s.research(network, id, taskTrace(id), m.Job.Company, state.Searched, private)
		cancel()
		accounting, release := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer release()
		cost := s.traceCost(accounting, taskTrace(id))
		err = s.updateMock(accounting, id, false, func(state *mockState) {
			state.Pool = append(state.Pool, pool...)
			state.ModelCost = addCost(state.ModelCost, cost)
		})
	}
	return id, errors.Join(err, ctx.Err())
}

func mock(row sqlitegen.Interview) (mockState, error) {
	var state mockState
	if row.Kind != "mock" {
		return state, errors.New("这场面试不是模拟面试")
	}
	if err := json.Unmarshal([]byte(row.Meta.String), &state); err != nil {
		return state, errors.New("无法读取模拟面试设置")
	}
	return state, nil
}

func (s *Service) writeMock(ctx context.Context, id int64, state mockState) error {
	raw, err := json.Marshal(state)
	if err != nil {
		return err
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		err := sqlitegen.New(tx).InterviewSaveMeta(ctx, sqlitegen.InterviewSaveMetaParams{ID: id,
			Meta: jsonText(raw), NowMs: s.deps.Now().UnixMilli()})
		return []store.Change{{Table: "interviews", ID: id}}, err
	})
}

func (s *Service) updateMock(ctx context.Context, id int64, acceptEnded bool, change func(*mockState)) error {
	lock := lockFor(s, id)
	lock.Lock()
	defer lock.Unlock()
	row, err := s.row(ctx, id)
	if err != nil || (row.EndedAt.Valid && !acceptEnded) {
		return err
	}
	state, err := mock(row)
	if err != nil {
		return err
	}
	change(&state)
	return s.writeMock(ctx, id, state)
}

func (s *Service) reserveTechnologies(ctx context.Context, id int64, tech []string) ([]string, bool) {
	var selected []string
	err := s.updateMock(ctx, id, false, func(state *mockState) {
		if state.Practice != nil || state.limit(s.deps.Now()) != "" {
			return
		}
		for _, name := range tech {
			if !slices.Contains(state.Searched, name) && len(selected) < 2 && len(state.Searched) < 16 {
				state.Searched = append(state.Searched, name)
				selected = append(selected, name)
			}
		}
	})
	return selected, err == nil && len(selected) > 0
}

func (s *Service) traceCost(ctx context.Context, trace string) (cost int64) {
	if err := s.read(ctx, func(q *sqlitegen.Queries) error {
		var err error
		cost, err = q.InterviewTraceCost(ctx, trace)
		return err
	}); err != nil {
		s.logWarning(ctx, 0, "读取模拟面试用量失败")
	}
	return cost
}

func (s *Service) billed(ctx context.Context, trace string, cost *int64) int64 {
	if cost != nil {
		return max(*cost, 0)
	}
	return s.traceCost(ctx, trace)
}

func addCost(a, b int64) int64 {
	if b > math.MaxInt64-a {
		return math.MaxInt64
	}
	return a + b
}

func (state mockState) limit(now time.Time) string {
	if state.StartsAt != 0 && now.UnixMilli()-state.StartsAt >= int64(state.Options.MaxMinutes)*60_000 {
		return "time_limit"
	}
	if addCost(state.ModelCost, state.VoiceCost) >= state.Options.MaxCostMicroCNY {
		return "cost_limit"
	}
	return ""
}

func (s *Service) SwitchToText(ctx context.Context, id int64) error {
	lock := lockFor(s, id)
	lock.Lock()
	defer lock.Unlock()
	s.mu.Lock()
	active := s.active[id] != nil || s.ending[id]
	s.mu.Unlock()
	if active {
		return ErrTurnInProgress
	}
	row, err := s.row(ctx, id)
	if err != nil {
		return err
	}
	if row.EndedAt.Valid {
		return errors.New("模拟面试已经结束")
	}
	state, err := mock(row)
	if err != nil || state.Options.Mode == "text" {
		return err
	}
	state.Options.Mode = "text"
	raw, err := json.Marshal(state)
	if err != nil {
		return err
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		err := sqlitegen.New(tx).InterviewSwitchText(ctx, sqlitegen.InterviewSwitchTextParams{
			ID: id, Meta: jsonText(raw), NowMs: s.deps.Now().UnixMilli(),
		})
		return []store.Change{{Table: "interviews", ID: id}}, err
	})
}

type CoverageItem struct {
	ExperienceID int64  `json:"experience_id"`
	Experience   string `json:"experience"`
	State        string `json:"state"`
	Questions    int    `json:"questions"`
	FollowUps    int    `json:"follow_ups"`
}

func coverage(state mockState, current int64) []CoverageItem {
	items := slices.Clone(state.Experiences)
	for i := range items {
		item := &items[i]
		item.State = "unasked"
		for _, v := range state.Visits {
			if v.ExperienceID == item.ExperienceID {
				item.State = "asked"
				item.Questions++
				if v.Action == "followup" {
					item.FollowUps++
				}
			}
		}
		if current > 0 && current == item.ExperienceID {
			item.State = "asking"
		}
	}
	return items
}

func (s *Service) Coverage(ctx context.Context, id int64) ([]CoverageItem, error) {
	row, err := s.row(ctx, id)
	if err != nil {
		return nil, err
	}
	state, err := mock(row)
	if err != nil {
		return nil, err
	}
	var current int64
	if !row.EndedAt.Valid && state.Reason == "" {
		if n := len(state.Visits); n > 0 {
			current = state.Visits[n-1].ExperienceID
		}
		s.mu.Lock()
		if t := s.active[id]; t != nil && !t.partial && t.plan.Action != "" {
			current = t.plan.ExperienceID
		}
		s.mu.Unlock()
	}
	return coverage(state, current), nil
}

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
	state.VoiceCost = max(state.VoiceCost, answer.VoiceCostMicroCNY)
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
		if ctx.Err() != nil && answer.VoiceCostMicroCNY > 0 {
			accounting, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			defer cancel()
			err = errors.Join(err, s.updateMock(accounting, id, true, func(state *mockState) {
				state.VoiceCost = max(state.VoiceCost, answer.VoiceCostMicroCNY)
			}))
		}
		return result, err
	}
	trace := taskTrace(id) + "-turn-" + rand.Text()
	var cost *int64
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
		result, err = s.finishTurn(storeCtx, id, turn, result, userLines, accepted, s.billed(storeCtx, trace, cost), stop,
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
		plan := visit{Turn: turn.number, Action: "new", ExperienceID: practice.ExperienceID,
			ClaimCode: practice.ClaimCode, LibraryID: practice.LibraryID}
		text := practice.Text
		if len(state.Visits) != 0 {
			if len(userLines) == 0 {
				return result, errors.New("请先回答这道练习题")
			}
			plan = visit{Turn: turn.number, Action: "finish"}
			text = "谢谢，这道题练习完毕。"
		}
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
	// 单价未知时无法执行本场的金额上限。
	req.Background = true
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
	response, err := s.deps.Caller.Call(runCtx, req)
	cost = response.CostMicroCNY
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
	accepted bool, cost int64, stop string, turnErr error, afterCommit func()) (followup.TurnResult, error) {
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
	state.ModelCost = addCost(state.ModelCost, cost)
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
