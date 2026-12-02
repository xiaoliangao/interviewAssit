package interview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"slices"
	"time"

	"cv/internal/followup"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type visit struct {
	Turn         int                 `json:"turn"`
	ExperienceID int64               `json:"experience_id,omitempty"`
	ClaimCode    string              `json:"claim_code,omitempty"`
	Action       string              `json:"action"`
	LibraryID    int64               `json:"library_id,omitempty"`
	PoolIndex    *int                `json:"pool_index,omitempty"`
	Ability      *AbilityQuestionRef `json:"ability,omitempty"`
}

type practiceQuestion struct {
	Text         string                `json:"text"`
	ExperienceID int64                 `json:"experience_id,omitempty"`
	ClaimCode    string                `json:"claim_code,omitempty"`
	LibraryID    int64                 `json:"library_id,omitempty"`
	Verbatim     bool                  `json:"verbatim,omitempty"`
	Questions    []PracticeSetQuestion `json:"questions,omitempty"`

	candidateClaims []string
}

type mockState struct {
	Options      followup.MockOptions `json:"options"`
	TargetID     int64                `json:"target_id,omitempty"`
	Source       ResumeSource         `json:"source"`
	Experiences  []CoverageItem       `json:"experiences"`
	Pool         []PoolQuestion       `json:"question_pool"`
	Searched     []string             `json:"searched,omitempty"`
	Visits       []visit              `json:"visits,omitempty"`
	StartsAt     int64                `json:"starts_at,omitempty"`
	NextTurn     int                  `json:"next_turn"`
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
		opts.MaxFollowUps < 0 || (opts.ApplicationID != nil && *opts.ApplicationID <= 0) {
		return opts, errors.New("模拟面试设置超出范围")
	}
	if opts.MaxMinutes == 0 {
		opts.MaxMinutes = 45
	}
	if opts.MaxFollowUps == 0 {
		opts.MaxFollowUps = 4
	}
	return opts, nil
}

func (s *Service) Prepare(ctx context.Context, opts followup.MockOptions) (int64, error) {
	return s.prepare(ctx, opts, 0, nil)
}

func (s *Service) prepare(ctx context.Context, opts followup.MockOptions, targetID int64, practice *practiceQuestion) (int64, error) {
	opts, err := defaults(opts)
	if err != nil {
		return 0, err
	}
	var appID int64
	if opts.ApplicationID != nil {
		appID = *opts.ApplicationID
	}
	var source *ResumeSource
	if targetID > 0 {
		source = &ResumeSource{Kind: SourceMaster, TargetID: targetID, Notice: "按开场所选方向的主简历"}
	}
	m, err := s.loadMaterial(ctx, appID, source)
	if err != nil {
		return 0, err
	}
	state := mockState{Options: opts, TargetID: m.Target, Source: m.Source, Pool: []PoolQuestion{}, Experiences: []CoverageItem{}, Practice: practice}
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
		if targetID > 0 {
			if err := validatePracticeSet(ctx, q, targetID, practice.Questions); err != nil {
				return nil, err
			}
		}
		id, err = q.InterviewCreateMock(ctx, sqlitegen.InterviewCreateMockParams{
			ApplicationID: store.NullInt64(opts.ApplicationID), Mode: store.NullString(opts.Mode), Meta: store.NullString(string(raw)), NowMs: s.deps.Now().UnixMilli(),
		})
		if err != nil {
			return nil, err
		}
		name := transcriptName(id)
		err = q.InterviewSetTranscript(ctx, sqlitegen.InterviewSetTranscriptParams{ID: id, TranscriptPath: store.NullString(name)})
		return []store.Change{{Table: "interviews", ID: id}}, err
	})
	if err != nil {
		return 0, err
	}
	if practice == nil && s.deps.Search != nil {
		network, cancel := context.WithTimeout(ctx, 45*time.Second)
		pool := s.research(network, id, taskTrace(id), m.Job.Company, state.Searched, private)
		cancel()
		save, release := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer release()
		err = s.updateMock(save, id, false, func(state *mockState) {
			state.Pool = append(state.Pool, pool...)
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
	// 旧版因费用停下的面试仍可继续，已结束的记录沿用正常结束状态。
	if state.Reason == "cost_limit" {
		state.Reason = ""
		if row.EndedAt.Valid {
			state.Reason = "finished"
		}
	}
	state.VoiceExams = slices.DeleteFunc(state.VoiceExams, func(exam voiceExam) bool {
		return exam.Outline.Reason == "cost_limit"
	})
	return state, nil
}

func (s *Service) writeMock(ctx context.Context, id int64, state mockState) error {
	raw, err := json.Marshal(state)
	if err != nil {
		return err
	}
	return s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		err := sqlitegen.New(tx).InterviewSaveMeta(ctx, sqlitegen.InterviewSaveMetaParams{ID: id,
			Meta: store.NullString(string(raw)), NowMs: s.deps.Now().UnixMilli()})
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

func (state mockState) limit(now time.Time) string {
	if state.StartsAt != 0 && now.UnixMilli()-state.StartsAt >= int64(state.Options.MaxMinutes)*60_000 {
		return "time_limit"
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
			ID: id, Meta: store.NullString(string(raw)), NowMs: s.deps.Now().UnixMilli(),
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
