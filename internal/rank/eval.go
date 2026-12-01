package rank

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"time"
)

const minSamples = 20
const sampleTime = "20060102T150405.000000000Z"

var sampleName = regexp.MustCompile(`^[0-9]{8}T[0-9]{6}\.[0-9]{9}Z-[1-9][0-9]*\.json$`)

type EvalCorrection struct {
	ResumeScore *int            `json:"resume_score"`
	TargetScore *int            `json:"target_score"`
	Dimensions  map[string]*int `json:"dimensions,omitempty"`
}

type EvalInput struct {
	JobID     int64          `json:"job_id"`
	TargetID  int64          `json:"target_id"`
	Corrected EvalCorrection `json:"corrected"`
	Note      string         `json:"note"`
}

type EvalStatus struct {
	Task       string `json:"task"`
	Count      int    `json:"count"`
	MinSamples int    `json:"min_samples"`
	Ready      bool   `json:"ready"`
}

type scoreCapture struct {
	JD            string       `json:"jd"`
	ScoringJD     string       `json:"scoring_jd,omitempty"`
	Claims        []sentClaim  `json:"claims"`
	Preferences   []string     `json:"preferences,omitempty"`
	ResumeOutput  *assessments `json:"resume_output"`
	CompanyOutput *assessments `json:"company_output"`
	ParseVersion  string       `json:"parse_prompt_version,omitempty"`
}

type evalSample struct {
	JobID         int64  `json:"job_id"`
	TargetID      int64  `json:"target_id"`
	ScoreID       int64  `json:"score_id"`
	ScoredAt      int64  `json:"scored_at"`
	CreatedAt     int64  `json:"created_at"`
	PromptVersion string `json:"prompt_version"`
	Model         string `json:"model"`
	ResumeScore   *int   `json:"resume_score"`
	TargetScore   *int   `json:"target_score"`
	scoreCapture
	Corrected EvalCorrection `json:"corrected"`
	Note      string         `json:"note"`
}

func (s *Service) capturePath(row ScoreRow) string {
	filename := fmt.Sprintf("%d-%d-%d-%d.json", row.ID, row.JobID, row.TargetID, row.CreatedAt)
	return filepath.Join(s.evals, ".rank-scores", filename)
}

func (s *Service) writeCapture(row ScoreRow, capture scoreCapture) error {
	if capture.Claims == nil {
		capture.Claims = []sentClaim{}
	}
	path := s.capturePath(row)
	temp, err := writeStaged(filepath.Dir(path), capture)
	if err != nil {
		return err
	}
	defer os.Remove(temp)
	// 先写脱敏快照，再提交对应的分数，提交后的记录即可加入评测集。
	return os.Rename(temp, path)
}

func writeStaged(dir string, data any) (string, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", errors.New("评测集目录不可用")
	}
	file, err := os.CreateTemp(dir, ".rank-")
	if err != nil {
		return "", err
	}
	name := file.Name()
	encoder := json.NewEncoder(file)
	encoder.SetIndent("", "  ")
	writeErr := encoder.Encode(data)
	if writeErr == nil {
		writeErr = file.Sync()
	}
	if err := errors.Join(writeErr, file.Close()); err != nil {
		os.Remove(name)
		return "", err
	}
	return name, nil
}

func (s *Service) AddEval(ctx context.Context, input EvalInput) (string, error) {
	if !correctedScore(input.Corrected.ResumeScore) || !correctedScore(input.Corrected.TargetScore) {
		return "", errors.New("纠正后的评分须在 0 到 100 之间")
	}
	keys := dimKeys()
	for key, value := range input.Corrected.Dimensions {
		if _, ok := keys[key]; !ok || !correctedScore(value) {
			return "", errors.New("评测样例包含未知维度或无效分数")
		}
	}
	row, err := s.latest(ctx, input.JobID, input.TargetID, false)
	if err != nil {
		return "", err
	}
	raw, err := os.ReadFile(s.capturePath(row))
	if errors.Is(err, fs.ErrNotExist) {
		return "", errors.New("此评分缺少当时的脱敏样例，请重新打分后加入评测集")
	}
	if err != nil {
		return "", err
	}
	var capture scoreCapture
	if err := json.Unmarshal(raw, &capture); err != nil {
		return "", errors.New("此评分的脱敏样例无法读取")
	}
	_, private, err := s.profilePrivacy(ctx)
	if err != nil {
		return "", err
	}
	now := s.now().UTC()
	sample := evalSample{
		JobID: row.JobID, TargetID: row.TargetID, ScoreID: row.ID, ScoredAt: row.CreatedAt, CreatedAt: now.UnixMilli(),
		PromptVersion: row.PromptVersion, Model: row.Model, ResumeScore: row.ResumeScore, TargetScore: row.TargetScore,
		scoreCapture: capture, Corrected: input.Corrected, Note: private.localMask(input.Note),
	}
	dir := filepath.Join(s.evals, "rank")
	temp, err := writeStaged(dir, sample)
	if err != nil {
		return "", err
	}
	defer os.Remove(temp)
	for at := now; ; at = at.Add(time.Nanosecond) {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		path := filepath.Join(dir, fmt.Sprintf("%s-%d.json", at.Format(sampleTime), row.JobID))
		err := os.Link(temp, path)
		if !errors.Is(err, fs.ErrExist) {
			if err != nil {
				return "", err
			}
			return path, nil
		}
	}
}

func correctedScore(value *int) bool { return value == nil || *value >= 0 && *value <= 100 }

func (s *Service) Evals(ctx context.Context, task string) (EvalStatus, error) {
	var status EvalStatus
	if task != "rank" {
		return status, errors.New("评测任务无效")
	}
	if err := ctx.Err(); err != nil {
		return status, err
	}
	status = EvalStatus{Task: task, MinSamples: minSamples}
	files, err := os.ReadDir(filepath.Join(s.evals, task))
	if errors.Is(err, fs.ErrNotExist) {
		return status, nil
	}
	if err != nil {
		return status, err
	}
	for _, file := range files {
		if file.Type().IsRegular() && sampleName.MatchString(file.Name()) {
			status.Count++
		}
	}
	status.Ready = status.Count >= status.MinSamples
	return status, nil
}
