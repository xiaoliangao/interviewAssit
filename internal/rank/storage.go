package rank

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"math"

	"cv/internal/jobs"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

const weightsKey = "rank.weights"

type ScoreRow struct {
	ID            int64            `json:"id"`
	JobID         int64            `json:"job_id"`
	TargetID      int64            `json:"target_id"`
	ResumeScore   *int             `json:"resume_score"`
	TargetScore   *int             `json:"target_score"`
	Detail        jobs.ScoreDetail `json:"detail"`
	Model         string           `json:"model"`
	PromptVersion string           `json:"prompt_version"`
	CreatedAt     int64            `json:"created_at"`
}

type ScoreView struct {
	ScoreRow
	ResumeDimensions []jobs.DimensionDef `json:"resume_dimensions"`
	TargetDimensions []jobs.DimensionDef `json:"target_dimensions"`
	ClaimTitles      map[string]string   `json:"claim_titles"`
}

func dimKeys() jobs.Weights {
	weights := make(jobs.Weights, len(jobs.ResumeDimensions)+len(jobs.TargetDimensions))
	for _, defs := range [][]jobs.DimensionDef{jobs.ResumeDimensions, jobs.TargetDimensions} {
		for _, def := range defs {
			weights[def.Key] = 1
		}
	}
	return weights
}

func normalizeWeights(prefs jobs.Weights) (jobs.Weights, error) {
	weights := dimKeys()
	for key, value := range prefs {
		if _, ok := weights[key]; !ok {
			return nil, errors.New("打分权重包含未知维度")
		}
		if value < 0 || value > 5 || math.IsNaN(value) {
			return nil, errors.New("打分权重须在 0 到 5 之间")
		}
		weights[key] = value
	}
	return weights, nil
}

func decodeWeights(raw []byte, err error) (jobs.Weights, error) {
	if errors.Is(err, sql.ErrNoRows) {
		return dimKeys(), nil
	}
	if err != nil {
		return nil, err
	}
	var weights jobs.Weights
	if err := json.Unmarshal(raw, &weights); err != nil {
		return nil, errors.New("已保存的打分权重格式无效")
	}
	return normalizeWeights(weights)
}

func (s *Service) Weights(ctx context.Context) (jobs.Weights, error) {
	return decodeWeights(s.db.GetSetting(ctx, weightsKey))
}

func (s *Service) SetWeights(ctx context.Context, input jobs.Weights) error {
	next, err := normalizeWeights(input)
	if err != nil {
		return err
	}
	if s.queue == nil {
		return errors.New("岗位评分队列未初始化")
	}
	raw, err := json.Marshal(next)
	if err != nil {
		return err
	}
	return s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		oldRaw, err := q.GetSetting(ctx, weightsKey)
		old, err := decodeWeights([]byte(oldRaw), err)
		if err != nil {
			return nil, err
		}
		if maps.Equal(old, next) {
			return nil, nil
		}
		_, err = q.PutSetting(ctx, sqlitegen.PutSettingParams{
			Key: weightsKey, Value: string(raw), UpdatedAt: s.now().UnixMilli(),
		})
		if err != nil {
			return nil, err
		}
		task, err := s.queue.EnqueueTx(ctx, tx, tasks.Spec{Kind: jobs.RankTask, Params: json.RawMessage(`{"job_ids":[]}`)})
		if err != nil {
			return nil, err
		}
		return []store.Change{{Table: "settings"}, {Table: "tasks", ID: task.ID}}, nil
	})
}

func sqlScore(value *int) sql.NullInt64 {
	if value == nil {
		return sql.NullInt64{}
	}
	return sql.NullInt64{Int64: int64(*value), Valid: true}
}

func scoreFromDB(row sqlitegen.JobScore) (ScoreRow, error) {
	result := ScoreRow{
		ID: row.ID, JobID: row.JobID, TargetID: row.TargetID, Model: row.Model,
		PromptVersion: row.PromptVersion, CreatedAt: row.CreatedAt,
	}
	if row.ResumeScore.Valid {
		result.ResumeScore = scoreValue(int(row.ResumeScore.Int64))
	}
	if row.TargetScore.Valid {
		result.TargetScore = scoreValue(int(row.TargetScore.Int64))
	}
	if err := json.Unmarshal([]byte(row.Detail), &result.Detail); err != nil {
		return ScoreRow{}, errors.New("岗位评分详情格式无效")
	}
	return result, nil
}

func (s *Service) appendScore(ctx context.Context, job sqlitegen.RankJobRow, row ScoreRow, capture scoreCapture) error {
	encoded, err := json.Marshal(row.Detail)
	if err != nil {
		return err
	}
	return s.db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		current, err := q.RankJob(ctx, job.ID)
		if err != nil {
			return nil, err
		}
		if current != job {
			return nil, errJobChanged
		}
		id, err := q.RankInsertScore(ctx, sqlitegen.RankInsertScoreParams{
			JobID: row.JobID, TargetID: row.TargetID, ResumeScore: sqlScore(row.ResumeScore), TargetScore: sqlScore(row.TargetScore),
			Detail: string(encoded), Model: row.Model, PromptVersion: row.PromptVersion, CreatedAt: row.CreatedAt,
		})
		if err != nil {
			return nil, err
		}
		row.ID = id
		if err := s.writeCapture(row, capture); err != nil {
			return nil, err
		}
		return []store.Change{{Table: "job_scores", ID: id}}, nil
	})
}

func (s *Service) History(ctx context.Context, jobID, targetID int64) ([]ScoreRow, error) {
	var history []ScoreRow
	err := s.db.ReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := sqlitegen.New(tx).RankHistory(ctx, sqlitegen.RankHistoryParams{JobID: jobID, TargetID: targetID})
		if err != nil {
			return err
		}
		history = make([]ScoreRow, 0, len(rows))
		for _, row := range rows {
			score, err := scoreFromDB(row)
			if err != nil {
				return err
			}
			history = append(history, score)
		}
		return nil
	})
	return history, err
}

func (s *Service) latest(ctx context.Context, jobID, targetID int64, live bool) (ScoreRow, error) {
	var score ScoreRow
	err := s.db.ReadTx(ctx, func(tx *sql.Tx) error {
		q := sqlitegen.New(tx)
		row, err := q.RankLatest(ctx, sqlitegen.RankLatestParams{JobID: jobID, TargetID: targetID})
		if err != nil {
			return err
		}
		score, err = scoreFromDB(row)
		if err == nil && live {
			score.ResumeScore, err = jobs.NewResumeScoreReader(q, targetID).Refresh(ctx, &score.Detail, score.ResumeScore)
		}
		return err
	})
	return score, err
}

func (s *Service) Explain(ctx context.Context, jobID, targetID int64) (ScoreView, error) {
	score, err := s.latest(ctx, jobID, targetID, true)
	if err != nil {
		return ScoreView{}, err
	}
	titles := make(map[string]string, len(score.Detail.Claims))
	if len(score.Detail.Claims) > 0 {
		byCode := make(map[string]bool, len(score.Detail.Claims))
		for _, code := range score.Detail.Claims {
			byCode[code] = true
		}
		experiences, err := s.profile.Experiences(ctx)
		if err != nil {
			return ScoreView{}, err
		}
		for _, experience := range experiences {
			for _, claim := range experience.Claims {
				if byCode[claim.Code] {
					titles[claim.Code] = claim.Title
				}
			}
		}
	}
	return ScoreView{ScoreRow: score, ResumeDimensions: jobs.ResumeDimensions,
		TargetDimensions: jobs.TargetDimensions, ClaimTitles: titles}, nil
}
