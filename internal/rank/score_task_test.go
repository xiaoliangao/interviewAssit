package rank

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"cv/internal/applog"
	"cv/internal/core/llmcall"
	"cv/internal/jobs"
	"cv/internal/llm"
	"cv/internal/llm/faux"
	"cv/internal/llm/redact"
	"cv/internal/tasks"
)

func (f *fixture) runScoreTask(t *testing.T, params string) tasks.Task {
	t.Helper()
	ctx := t.Context()
	task, err := f.queue.Enqueue(ctx, tasks.Spec{Kind: jobs.RankTask, Params: json.RawMessage(params)})
	must(t, err)
	ran, err := f.queue.RunOne(ctx)
	must(t, err)
	if !ran {
		t.Fatal("评分任务未运行")
	}
	task, err = f.db.TaskByID(ctx, task.ID)
	must(t, err)
	return task
}

func TestScoreTaskModelOutput(t *testing.T) {
	const jd = "熟练 Go。金丝雀甲专用岗位描述。"
	for _, tc := range []struct {
		name, education, failure string
	}{
		{"未知分数和引用", `{"score":null,"quote":null,"reason":null}`, ""},
		{"有分数但缺少引用", `{"score":85,"quote":null,"reason":null,"claims":["E05"]}`, ""},
		{"引用类型错误", `{"score":85,"quote":42}`, "模型回答未通过结构校验"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			f := newFixture(t)
			f.addJob(t, 1, jobs.Full, jd, nil, "open")
			output := fmt.Sprintf(`{"dimensions":{"skills":{"score":80,"quote":"熟练 Go","reason":null,"claims":["E05"]},"education":%s}}`, tc.education)
			step := faux.Step{Deltas: []string{output}}
			gateway := llm.Gateway{
				Routing:   llm.Routing{Main: testModel},
				Providers: map[string]llm.Provider{testModel.Provider: faux.New(step, step)},
			}
			f.model.respond = func(req llmcall.Request) (string, error) {
				if req.Call.Task == llm.TaskParseJob {
					return "{}", nil
				}
				result, err := gateway.Call(ctx, req.Call)
				if err != nil {
					// 下层错误可能附有原文，评分详情只能保存可公开的分类。
					return "", errors.Join(err, errors.New(jd))
				}
				return string(result.JSON), nil
			}
			task := f.runScoreTask(t, `{"job_ids":[1],"target_id":1}`)
			if task.State != "done" || task.LastError.String != "" {
				t.Fatalf("评分任务状态 %q，原因 %q", task.State, task.LastError.String)
			}
			row, err := f.s.Explain(ctx, 1, 1)
			must(t, err)
			if tc.failure != "" {
				warning := jobs.Gate{Key: "score_failure", Reason: tc.failure, From: "jd"}
				if row.ResumeScore != nil || row.Model != "local" || !slices.Contains(row.Detail.Warnings, warning) {
					t.Fatalf("失败后的本地评分 %+v", row)
				}
				return
			}
			if !sameScore(row.ResumeScore, scoreValue(80)) || row.PromptVersion != "score-v2" {
				t.Fatalf("简历分 %v，提示词版本 %q", row.ResumeScore, row.PromptVersion)
			}
			for _, dim := range row.Detail.Resume {
				if dim.Key == "education" && (dim.Score != nil || len(dim.Claims) != 0 || dim.Reason != "") {
					t.Fatalf("缺少引文的维度仍有评分依据 %+v", dim)
				}
				if dim.Key == "skills" && (!sameScore(dim.Score, scoreValue(80)) || dim.Reason != "") {
					t.Fatalf("有引文的维度未保留有效分数 %+v", dim)
				}
			}
		})
	}
}

func TestScoreBatchParseFailure(t *testing.T) {
	const jd = "熟练 Go。"
	const invalidJD = "金丝雀甲专用岗位描述。"
	parse := faux.Step{Deltas: []string{"{}"}}
	score := faux.Step{Deltas: []string{`{"dimensions":{"skills":{"score":80,"quote":"熟练 Go","claims":["E05"]}}}`}}
	invalid := faux.Step{Deltas: []string{invalidJD}}
	for _, tc := range []struct {
		name, state, reason string
		middle              []faux.Step
	}{
		{"结构校验", "done", "模型回答未通过结构校验", []faux.Step{invalid, invalid}},
		{"回答不完整", "done", "模型回答不完整", []faux.Step{{Err: &llm.IncompleteOutputError{Reason: "length"}}}},
		{"鉴权失败", "waiting_user", "密钥无效", []faux.Step{{Err: &llm.ProviderError{Kind: llm.ErrorKey, Status: 401}}}},
		{"隐私拦截", "waiting_user", redact.ErrUnknownPlaceholder.Error(), []faux.Step{{Err: redact.ErrUnknownPlaceholder}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			f := newFixture(t)
			other := f.p.targets[0]
			other.ID, other.Name = 2, "后端实习"
			f.p.targets = append(f.p.targets, other)
			writeFixture(t, f.db, func(tx *sql.Tx) error {
				_, err := tx.ExecContext(ctx, "INSERT INTO targets(id,name,job_type,created_at,updated_at) VALUES(2,?,'intern',0,0)", other.Name)
				return err
			})
			for i, text := range []string{jd, invalidJD, jd} {
				f.addJob(t, int64(i+1), jobs.Full, text, &jobs.JDFields{Cities: []string{"上海"}}, "open")
			}
			steps := append([]faux.Step{parse, score, score}, tc.middle...)
			provider := faux.New(append(steps, parse, score, score)...)
			gateway := llm.Gateway{Routing: llm.Routing{Main: testModel}, Providers: map[string]llm.Provider{testModel.Provider: provider}}
			f.model.respond = func(req llmcall.Request) (string, error) {
				answer, err := gateway.Call(ctx, req.Call)
				return string(answer.JSON), err
			}
			var err error
			f.s.log, err = applog.New(t.TempDir(), func(s string) string { return s }, f.s.now)
			must(t, err)
			task := f.runScoreTask(t, `{"job_ids":[1,2,3]}`)
			if task.State != tc.state || task.Attempts != 1 {
				t.Fatalf("批次状态 %q，执行次数 %d", task.State, task.Attempts)
			}
			first, err := f.s.Explain(ctx, 1, 1)
			must(t, err)
			if !sameScore(first.ResumeScore, scoreValue(80)) || first.Model != modelName(testModel) {
				t.Fatalf("第一个岗位评分 %+v", first)
			}
			calls := len(provider.Requests())
			if tc.state == "waiting_user" {
				if calls != 4 || !strings.Contains(task.LastError.String, tc.reason) {
					t.Fatalf("挂起原因 %q，调用次数 %d", task.LastError.String, calls)
				}
				for _, id := range []int64{2, 3} {
					if _, err := f.s.Explain(ctx, id, 1); !errors.Is(err, sql.ErrNoRows) {
						t.Fatalf("挂起后的岗位 %d，读取结果 %v", id, err)
					}
				}
				return
			}
			middle, err := f.s.Explain(ctx, 2, 1)
			must(t, err)
			last, err := f.s.Explain(ctx, 3, 1)
			must(t, err)
			warning := jobs.Gate{Key: "score_failure", Reason: tc.reason, From: "jd"}
			if calls != 6+len(tc.middle) || task.LastError.Valid || !sameScore(last.ResumeScore, scoreValue(80)) || last.Model != modelName(testModel) ||
				middle.Model != "local" || middle.ResumeScore != nil || !slices.Contains(middle.Detail.Warnings, warning) ||
				!sameScore(dimensionsByKey(middle.Detail.Target, "city"), scoreValue(100)) {
				t.Fatalf("调用 %d 次，第二、三个岗位评分 %+v、%+v", calls, middle, last)
			}
			secondTarget, err := f.s.Explain(ctx, 2, other.ID)
			must(t, err)
			if secondTarget.ResumeScore != nil || secondTarget.Model != "local" || !slices.Contains(secondTarget.Detail.Warnings, warning) {
				t.Fatalf("另一个方向的本地评分 %+v", secondTarget)
			}
			logs, err := f.s.log.ByTrace(ctx, task.TraceID)
			must(t, err)
			if len(logs) != 1 || !strings.Contains(string(logs[0]), `"level":"WARN"`) ||
				!strings.Contains(string(logs[0]), `"msg":"岗位 2 评分失败：`+tc.reason+`"`) {
				t.Fatalf("批次日志 %s", logs)
			}
		})
	}
}
