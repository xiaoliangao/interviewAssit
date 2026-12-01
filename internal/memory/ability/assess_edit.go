package ability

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
	"strconv"
	"strings"

	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type SetEvidenceLinksRequest struct {
	TargetID int64          `json:"target_id"`
	SkillID  int64          `json:"skill_id"`
	Revision int64          `json:"revision"`
	Links    []EvidenceLink `json:"links"`
}

func (s *Service) SetEvidenceLinks(ctx context.Context, req SetEvidenceLinksRequest) (RevisionResult, error) {
	next, err := s.edit(ctx, req.TargetID, req.Revision,
		func(q *sqlitegen.Queries, skills []Skill, draft *storedDraft, now int64) (bool, error) {
			index := skillIndex(skills, req.SkillID)
			if index < 0 || skills[index].Disabled || skills[index].RubricVersion <= 0 {
				return false, sql.ErrNoRows
			}
			set, err := evidenceRows(ctx, q, draft.TargetID)
			if err != nil {
				return false, err
			}
			links := append([]EvidenceLink{}, req.Links...)
			slices.SortFunc(links, compareLinks)
			links = slices.Compact(links)
			for _, link := range links {
				if link.Kind == "question" && link.ID > 0 && link.SubIndex == 0 {
					if _, err := q.LibraryQuestion(ctx, link.ID); err == nil {
						continue
					} else if !errors.Is(err, sql.ErrNoRows) {
						return false, err
					}
				}
				available := slices.ContainsFunc(set.rows, func(c evidenceCandidate) bool {
					return c.link == link
				})
				if !available {
					return false, errors.New("关联的证据不存在或不属于此方向")
				}
			}
			raw, err := json.Marshal(links)
			if err != nil {
				return false, err
			}
			return true, q.AbilityWriteEvidenceLinks(ctx, sqlitegen.AbilityWriteEvidenceLinksParams{
				SkillID: req.SkillID, EvidenceLinks: string(raw), UpdatedAt: now,
			})
		})
	return RevisionResult{Revision: next}, err
}

type CorrectGradeRequest struct {
	TargetID  int64         `json:"target_id"`
	SkillID   int64         `json:"skill_id"`
	EvalEpoch int64         `json:"eval_epoch"`
	Grade     *string       `json:"grade"`
	Refs      []EvidenceRef `json:"refs"`
	AddToEval bool          `json:"add_to_eval"`
}

type CorrectGradeResult struct {
	EvalEpoch int64 `json:"eval_epoch"`
	GradeID   int64 `json:"grade_id"`
	EvalAdded bool  `json:"eval_added"`
}

type correction struct {
	params   assessTaskParams
	snapshot evidenceSnapshot
	rubric   RubricVersion
	grade    string
	checks   []GradeCheck
}

func checkedCorrection(ctx context.Context, q *sqlitegen.Queries, req CorrectGradeRequest) (correction, error) {
	var out correction
	target, err := resolveTarget(ctx, q, req.TargetID)
	if err != nil {
		return out, err
	}
	data, err := readAssessmentTarget(ctx, q, target.ID)
	if err != nil {
		return out, err
	}
	index := skillIndex(data.skills, req.SkillID)
	if index < 0 || data.skills[index].Disabled || data.skills[index].RubricVersion <= 0 {
		return out, sql.ErrNoRows
	}
	skill := data.skills[index]
	out.snapshot = data.snapshot(skill)
	if req.EvalEpoch <= 0 || skill.EvalEpoch != req.EvalEpoch || skill.EvalHash != out.snapshot.hash {
		return out, ErrRevision
	}
	if req.Grade != nil {
		out.grade = *req.Grade
		if !slices.Contains(grades[:], out.grade) {
			return out, errors.New("纠正后的档位须为 A 至 E")
		}
	}
	var refs []EvidenceRef
	var strong bool
	for _, ref := range req.Refs {
		c, ok := validReference(ref, out.snapshot.candidates)
		if !ok || !c.supportsGrade() {
			return out, errors.New("纠正所选的依据已移除或只能用于解释不足")
		}
		if !slices.Contains(refs, ref) {
			refs = append(refs, ref)
		}
		strong = strong || c.strong()
	}
	if out.grade != "" && (len(refs) == 0 || len(refs) > 4 || (out.grade == "A" || out.grade == "B") && !strong) ||
		out.grade == "" && len(refs) > 0 {
		return out, errors.New("该档位缺少有效依据，A 和 B 需要正确模拟回答或已核对源码")
	}
	out.params = assessTaskParams{TargetID: target.ID, SkillID: skill.ID, Version: skill.RubricVersion, Epoch: skill.EvalEpoch, Hash: out.snapshot.hash}
	out.rubric, err = loadRubric(ctx, q, skill.ID, skill.RubricVersion)
	if err != nil {
		return out, err
	}
	out.checks = unknownChecks()
	old, err := gradeAt(ctx, q, out.params)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return out, err
	}
	var oldEvidence gradeEvidence
	if err == nil {
		_ = json.Unmarshal([]byte(old.Evidence), &oldEvidence)
	}
	for i, check := range out.checks {
		if check.Grade == out.grade {
			out.checks[i] = GradeCheck{Grade: out.grade, State: "pass", Refs: refs}
			continue
		}
		for _, previous := range oldEvidence.Checks {
			if previous.Grade != check.Grade || previous.State != "partial" && previous.State != "fail" {
				continue
			}
			for _, ref := range previous.Refs {
				if _, valid := validReference(ref, out.snapshot.candidates); valid {
					check.Refs = append(check.Refs, ref)
				}
			}
			if len(check.Refs) > 0 {
				check.State = previous.State
				out.checks[i] = check
			}
		}
	}
	return out, nil
}

func (s *Service) CorrectGrade(ctx context.Context, req CorrectGradeRequest) (CorrectGradeResult, error) {
	var result CorrectGradeResult
	var stage, published string
	var sample assessmentSample
	if req.AddToEval {
		var proposed correction
		err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
			var err error
			proposed, err = checkedCorrection(ctx, sqlitegen.New(tx), req)
			return err
		})
		if err != nil {
			return result, err
		}
		if s.deps.Caller == nil || proposed.grade == "" {
			return result, errors.New("加入评测集需要脱敏服务及已纠正的档位")
		}
		// 评测样例有单独的占位符范围，避免混用实际任务的对照表。
		scope := redact.Scope{Kind: redact.ScopeTask, ID: (1 << 61) + proposed.params.SkillID}
		input, err := s.prepareAssessment(ctx, scope, proposed.rubric.Criteria, proposed.snapshot.candidates)
		if err != nil {
			return result, err
		}
		if !slices.ContainsFunc(input.Evidence, func(item assessmentFragment) bool { return item.source.supportsGrade() }) {
			return result, errors.New("所选证据脱敏后无法加入评测集")
		}
		sample = assessmentSample{Task: string(llm.TaskAssessment), PromptVersion: assessmentPromptVersion,
			ExpectedGrade: proposed.grade, Input: input}
		stage, err = s.stageAssessmentSample(sample)
		if err != nil {
			return result, err
		}
		defer os.Remove(stage)
	}
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		check, err := checkedCorrection(ctx, q, req)
		if err != nil {
			return nil, err
		}
		params := check.params
		params.Epoch++
		if err := assignSnapshot(ctx, q, params); err != nil {
			return nil, err
		}
		id, err := appendGrade(ctx, q, params, check.grade, "local", assessmentPromptVersion, "manual_correction",
			check.checks, s.deps.Now().UnixMilli())
		if err != nil {
			return nil, err
		}
		if id == 0 {
			return nil, ErrRevision
		}
		if stage != "" {
			published, err = publishAssessmentSample(stage, id)
			if err != nil {
				return nil, err
			}
		}
		result = CorrectGradeResult{EvalEpoch: params.Epoch, GradeID: id, EvalAdded: published != ""}
		return []store.Change{{Table: "skill_grades", ID: req.SkillID}}, nil
	})
	if err != nil {
		if published != "" {
			_ = os.Remove(published)
		}
		return CorrectGradeResult{}, err
	}
	return result, nil
}

type assessmentSample struct {
	Task          string          `json:"task"`
	PromptVersion string          `json:"prompt_version"`
	ExpectedGrade string          `json:"expected_grade"`
	Input         assessmentInput `json:"input"`
}

func (s *Service) stageAssessmentSample(sample assessmentSample) (string, error) {
	dir := filepath.Join(s.deps.DB.Layout.Evals, string(llm.TaskAssessment))
	if err := os.Mkdir(dir, 0700); err != nil && !errors.Is(err, fs.ErrExist) {
		return "", err
	}
	stat, err := os.Lstat(dir)
	if err != nil || !stat.IsDir() {
		return "", errors.New("能力评测目录不可用")
	}
	temp, err := os.CreateTemp(dir, ".assessment-")
	if err != nil {
		return "", err
	}
	name := temp.Name()
	err = json.NewEncoder(temp).Encode(sample)
	if err == nil {
		err = temp.Sync()
	}
	if err := errors.Join(err, temp.Close()); err != nil {
		_ = os.Remove(name)
		return "", err
	}
	return name, nil
}

func publishAssessmentSample(stage string, gradeID int64) (string, error) {
	path := filepath.Join(filepath.Dir(stage), fmt.Sprintf("%d.json", gradeID))
	if err := os.Rename(stage, path); err != nil {
		return "", err
	}
	return path, nil
}

func (s *Service) AssessmentSampleCount(ctx context.Context) (int, error) {
	rows, err := os.ReadDir(filepath.Join(s.deps.DB.Layout.Evals, string(llm.TaskAssessment)))
	if errors.Is(err, fs.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	ids := []int64{}
	for _, row := range rows {
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		if name, ok := strings.CutSuffix(row.Name(), ".json"); row.Type().IsRegular() && ok {
			if id, err := strconv.ParseInt(name, 10, 64); err == nil && id > 0 {
				ids = append(ids, id)
			}
		}
	}
	raw, err := json.Marshal(ids)
	if err != nil {
		return 0, err
	}
	var count int64
	err = s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		count, err = sqlitegen.New(tx).AbilityCountCorrectionSamples(ctx, string(raw))
		return err
	})
	return int(count), err
}
