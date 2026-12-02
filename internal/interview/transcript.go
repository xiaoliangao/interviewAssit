package interview

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"

	"cv/internal/followup"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

type SpokenLine struct {
	Speaker     string `json:"speaker"`
	StartMs     int64  `json:"start_ms"`
	EndMs       int64  `json:"end_ms"`
	Text        string `json:"text"`
	Turn        int    `json:"turn"`
	Index       int    `json:"index"`
	Interrupted bool   `json:"interrupted,omitempty"`
	Transition  bool   `json:"transition,omitempty"`
}

type Transcript struct {
	InterviewID int64        `json:"interview_id"`
	Lines       []SpokenLine `json:"lines"`
}

func transcriptName(id int64) string { return fmt.Sprintf("%d.json", id) }

func (s *Service) Transcript(ctx context.Context, id int64) (Transcript, error) {
	row, err := s.row(ctx, id)
	if err != nil {
		return Transcript{}, err
	}
	return s.readTranscript(row)
}

func (s *Service) readTranscript(row sqlitegen.Interview) (Transcript, error) {
	out := Transcript{InterviewID: row.ID, Lines: []SpokenLine{}}
	if row.Kind != "mock" || !row.TranscriptPath.Valid || row.TranscriptPath.String != transcriptName(row.ID) {
		return out, errors.New("这场面试没有可读取的转写路径")
	}
	root, err := os.OpenRoot(s.deps.Layout.Transcripts)
	if err != nil {
		return out, err
	}
	defer root.Close()
	raw, err := root.ReadFile(row.TranscriptPath.String)
	if errors.Is(err, fs.ErrNotExist) && !row.EndedAt.Valid {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return out, errors.New("面试转写 JSON 无法读取")
	}
	if out.InterviewID != row.ID {
		return out, errors.New("转写的面试编号不一致")
	}
	return out, nil
}

func (s *Service) appendTranscript(row sqlitegen.Interview, lines []SpokenLine) error {
	if len(lines) == 0 {
		return nil
	}
	t, err := s.readTranscript(row)
	if err != nil {
		return err
	}
	for _, line := range lines {
		if !slices.ContainsFunc(t.Lines, func(old SpokenLine) bool {
			return old.Turn == line.Turn && old.Speaker == line.Speaker && old.Index == line.Index
		}) {
			t.Lines = append(t.Lines, line)
		}
	}
	// 已有语音转写按到达顺序写入；切文字后只需追加同轮的回答和问题。
	if state, err := mock(row); err == nil && state.VoiceOpening != nil {
		return s.writeTranscript(t)
	}
	slices.SortStableFunc(t.Lines, func(a, b SpokenLine) int {
		if a.Turn != b.Turn {
			return a.Turn - b.Turn
		}
		if a.Speaker != b.Speaker {
			return strings.Compare(a.Speaker, b.Speaker)
		}
		return a.Index - b.Index
	})
	return s.writeTranscript(t)
}

func (s *Service) writeTranscript(t Transcript) error {
	file, err := os.CreateTemp(s.deps.Layout.Transcripts, ".interview-")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	err = json.NewEncoder(file).Encode(t)
	if err == nil {
		err = file.Sync()
	}
	if err := errors.Join(err, file.Close()); err != nil {
		return err
	}
	return os.Rename(file.Name(), filepath.Join(s.deps.Layout.Transcripts, transcriptName(t.InterviewID)))
}

func answerLines(a followup.Answer, turn int, now int64) ([]SpokenLine, error) {
	if strings.TrimSpace(a.Text) == "" {
		return nil, nil
	}
	start, end := a.StartMs, a.EndMs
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
		return nil, errors.New("回答起止时间无效")
	}
	lines := []SpokenLine{}
	for _, text := range splitSentences(a.Text) {
		lines = append(lines, SpokenLine{Speaker: "candidate", StartMs: start, EndMs: end, Text: text, Turn: turn, Index: len(lines)})
	}
	return lines, nil
}

func splitSentences(text string) []string {
	var lines []string
	begin := 0
	push := func(at int) {
		if sentence := strings.TrimSpace(text[begin:at]); sentence != "" {
			lines = append(lines, sentence)
		}
		begin = at
	}
	for i, r := range text {
		switch r {
		case '。', '？', '！', '?', '!', '\n':
			push(i + utf8.RuneLen(r))
		case '.':
			rest := text[i+1:]
			if rest == "" || strings.HasPrefix(rest, " ") {
				push(i + 1)
			}
		}
	}
	push(len(text))
	return lines
}

func (s *Service) Played(ctx context.Context, id int64, turn, index int, startMs, endMs int64) error {
	if startMs < 0 || endMs < startMs || index < 0 {
		return errors.New("播报句子的起止时间无效")
	}
	lock := lockFor(s, id)
	lock.Lock()
	defer lock.Unlock()
	s.mu.Lock()
	t := s.voice[id][turn]
	if t == nil || index >= len(t.output) || t.played[index] {
		s.mu.Unlock()
		return nil
	}
	line, plan := t.output[index], t.plan
	s.mu.Unlock()
	row, err := s.row(ctx, id)
	if err != nil || row.EndedAt.Valid {
		return err
	}
	line.StartMs, line.EndMs = startMs, endMs
	if err := s.appendTranscript(row, []SpokenLine{line}); err != nil {
		return err
	}
	state, err := mock(row)
	if err != nil {
		return err
	}
	recordVisit(&state, plan)
	if err := s.writeMock(ctx, id, state); err != nil {
		return err
	}
	s.mu.Lock()
	t.played[index] = true
	if s.active[id] != t && len(t.played) == len(t.output) {
		delete(s.voice[id], turn)
	}
	s.mu.Unlock()
	return nil
}

func (s *Service) End(ctx context.Context, id int64, reason string) error {
	if s.deps.Queue == nil {
		return errors.New("模拟面试复盘需要任务队列")
	}
	lock := lockFor(s, id)
	lock.Lock()
	s.mu.Lock()
	busy := s.active[id] != nil || s.ending[id]
	if !busy {
		s.ending[id] = true
	}
	s.mu.Unlock()
	lock.Unlock()
	if busy {
		return ErrTurnInProgress
	}
	defer func() {
		s.dropBackground(id)
		s.mu.Lock()
		delete(s.ending, id)
		s.mu.Unlock()
	}()
	// 后台任务退出时可能要取得面试锁，等待期间放开锁并禁止开新一轮。
	s.stopBackground(id)
	lock.Lock()
	defer lock.Unlock()
	row, err := s.row(ctx, id)
	if err != nil || row.EndedAt.Valid {
		return err
	}
	state, err := mock(row)
	if err != nil {
		return err
	}
	transcript, err := s.readTranscript(row)
	if err != nil {
		return err
	}
	if err := s.writeTranscript(transcript); err != nil {
		return err
	}
	if state.Reason == "" {
		state.Reason = strings.TrimSpace(reason)
		if state.Reason == "" || state.Reason == "cost_limit" {
			state.Reason = "finished"
		}
	}
	raw, err := json.Marshal(state)
	if err != nil {
		return err
	}
	params, err := json.Marshal(debriefParams{InterviewID: id})
	if err != nil {
		return err
	}
	err = s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		now := s.deps.Now().UnixMilli()
		var duration int64
		if state.StartsAt != 0 {
			duration = max(0, now-state.StartsAt) / 1000
		}
		if err := q.InterviewSaveMeta(ctx, sqlitegen.InterviewSaveMetaParams{ID: id, Meta: store.NullString(string(raw)), NowMs: now}); err != nil {
			return nil, err
		}
		if err := q.InterviewEndMock(ctx, sqlitegen.InterviewEndMockParams{ID: id, NowMs: store.Int64Value(now), DurationS: store.Int64Value(duration)}); err != nil {
			return nil, err
		}
		job, err := s.deps.Queue.EnqueueTx(ctx, tx, tasks.Spec{Kind: TaskDebrief, Params: params,
			IdempotencyKey: fmt.Sprintf("%s:%d", TaskDebrief, id)})
		return []store.Change{{Table: "interviews", ID: id}, {Table: "tasks", ID: job.ID}}, err
	})
	if err == nil {
		s.mu.Lock()
		delete(s.voice, id)
		s.mu.Unlock()
	}
	return err
}
