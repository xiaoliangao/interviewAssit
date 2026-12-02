package rank

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"

	"cv/internal/applog"
	"cv/internal/core/llmcall"
	"cv/internal/jobs"
	"cv/internal/llm/redact"
	"cv/internal/memory"
	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

type Profile interface {
	Targets(context.Context) ([]profile.Target, error)
	Experiences(context.Context) ([]profile.Experience, error)
	RegistryFields(context.Context) ([]profile.RegistryEntry, error)
	RevealRegistry(context.Context, string) (string, error)
}

type Queue interface {
	RegisterWith(string, tasks.Handler, tasks.TaskOptions)
	EnqueueTx(context.Context, *sql.Tx, tasks.Spec) (tasks.Task, error)
}

type Deps struct {
	DB      *store.DB
	Queue   Queue
	Caller  llmcall.Caller
	Profile Profile
	Memory  memory.Store
	Evals   string
	Now     func() time.Time
	Log     *applog.Logger
}

type Service struct {
	db      *store.DB
	queue   Queue
	caller  llmcall.Caller
	profile Profile
	memory  memory.Store
	evals   string
	now     func() time.Time
	log     *applog.Logger
	jobLock [64]sync.Mutex
}

var _ jobs.Scorer = (*Service)(nil)
var _ Profile = (*profile.Service)(nil)
var errJobChanged = scoreFailure{reason: "岗位内容在评分时发生变化，请重试"}

type scoreFailure struct {
	reason string
	cause  error
}

func (e scoreFailure) Error() string      { return e.reason }
func (e scoreFailure) TaskReason() string { return e.reason }
func (e scoreFailure) Unwrap() error      { return e.cause }

func New(deps Deps) *Service {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	if deps.Evals == "" && deps.DB != nil {
		deps.Evals = deps.DB.Layout.Evals
	}
	s := &Service{
		db: deps.DB, queue: deps.Queue, caller: deps.Caller, profile: deps.Profile,
		memory: deps.Memory, evals: deps.Evals, now: deps.Now, log: deps.Log,
	}
	if s.queue != nil {
		s.queue.RegisterWith(jobs.RankTask, s.handleTask, tasks.TaskOptions{Network: true})
	}
	return s
}

func (s *Service) handleTask(ctx context.Context, task tasks.Task) error {
	var params jobs.RankParams
	if err := json.Unmarshal([]byte(task.Params), &params); err != nil {
		return scoreFailure{reason: "岗位评分任务参数无效"}
	}
	if params.JobIDs == nil {
		return scoreFailure{reason: "岗位评分任务缺少岗位编号"}
	}
	err := s.score(ctx, params, &task)
	var failure scoreFailure
	if err == nil || errors.As(err, &failure) {
		return err
	}
	return scoreFailure{reason: "无法读取或保存岗位评分资料，请检查本地数据后重试", cause: err}
}

func (s *Service) Score(ctx context.Context, jobIDs []int64, targetID int64) error {
	return s.score(ctx, jobs.RankParams{JobIDs: jobIDs, TargetID: targetID}, nil)
}

type targetRun struct {
	profile.Target
	excludes []memory.Memory
	likes    []memory.Memory
}

type jobRun struct {
	failedJD   sqlitegen.RankJobRow
	parseError contentFailure
	warned     bool
}

func (s *Service) score(ctx context.Context, params jobs.RankParams, task *tasks.Task) error {
	jobIDs := params.JobIDs
	allJobs := len(jobIDs) == 0 && task != nil
	if allJobs {
		err := s.db.ReadTx(ctx, func(tx *sql.Tx) error {
			var err error
			jobIDs, err = sqlitegen.New(tx).RankJobIDs(ctx)
			return err
		})
		if err != nil {
			return err
		}
	}
	if len(jobIDs) == 0 {
		return nil
	}
	uniqueIDs := make([]int64, 0, len(jobIDs))
	seen := make(map[int64]bool, len(jobIDs))
	for _, id := range jobIDs {
		if id < 1 {
			return scoreFailure{reason: "岗位编号无效"}
		}
		if !seen[id] {
			uniqueIDs = append(uniqueIDs, id)
			seen[id] = true
		}
	}
	jobIDs = uniqueIDs
	targets, err := s.profile.Targets(ctx)
	if err != nil {
		return err
	}
	directions := make([]targetRun, 0, len(targets))
	for _, target := range targets {
		if params.TargetID != 0 && target.ID != params.TargetID {
			continue
		}
		direction := targetRun{Target: target}
		if s.memory != nil {
			direction.excludes, err = s.memory.Existing(ctx, memory.PrefCompanyExclude, target.ID)
			if err != nil {
				return err
			}
			direction.likes, err = s.memory.Existing(ctx, memory.PrefCompanyLike, target.ID)
			if err != nil {
				return err
			}
		}
		directions = append(directions, direction)
	}
	if len(directions) == 0 {
		if params.TargetID != 0 {
			return scoreFailure{reason: "找不到可打分的求职方向"}
		}
		return nil
	}
	edu, private, err := s.profilePrivacy(ctx)
	if err != nil {
		return err
	}
	weights, err := s.Weights(ctx)
	if err != nil {
		return err
	}
	model := &modelSession{privacyRules: private, caller: s.caller, scope: redact.Scope{Kind: redact.ScopeTask}}
	if task != nil {
		model.scope.ID, model.taskID, model.traceID = task.ID, &task.ID, task.TraceID
	}
	done, total := 0, len(jobIDs)*len(directions)
	tasks.SetProgress(ctx, fmt.Sprintf("岗位评分 %d/%d", done, total))
	for _, id := range jobIDs {
		lock := &s.jobLock[id%int64(len(s.jobLock))]
		lock.Lock()
		var run jobRun
		for _, direction := range directions {
			if err = ctx.Err(); err != nil {
				break
			}
			for attempt := 0; attempt < 2; attempt++ {
				err = s.scorePair(ctx, id, direction, edu, weights, model, allJobs, &run)
				if !errors.Is(err, errJobChanged) {
					break
				}
			}
			if err != nil {
				break
			}
			done++
			tasks.SetProgress(ctx, fmt.Sprintf("岗位评分 %d/%d", done, total))
		}
		lock.Unlock()
		if err != nil {
			return err
		}
	}
	return nil
}

func effectiveMemories(items []memory.Memory, now time.Time, jobType profile.JobType, targetID int64, sent bool) []string {
	var texts []string
	for _, item := range items {
		if item.Status != memory.Active || item.SupersededAt != nil || item.TargetID != 0 && item.TargetID != targetID ||
			(item.ValidFrom != nil && item.ValidFrom.After(now)) || (item.ValidTo != nil && item.ValidTo.Before(now)) ||
			(len(item.Uses) > 0 && !slices.Contains(item.Uses, memory.UseRank)) ||
			!appliesTo(item.Condition, jobType) {
			continue
		}
		text := item.Content
		if sent && item.SendForm != "" {
			text = item.SendForm
		}
		if text = strings.TrimSpace(text); text != "" && !slices.Contains(texts, text) {
			texts = append(texts, text)
		}
	}
	return texts
}

func appliesTo(condition string, jobType profile.JobType) bool {
	switch strings.ToLower(strings.TrimSpace(condition)) {
	case "":
		return true
	case "仅实习", "只看实习", "实习", "实习时", "intern":
		return jobType == profile.Intern
	case "仅校招", "只看校招", "校招", "校招时", "campus":
		return jobType == profile.Campus
	case "仅社招", "只看社招", "社招", "社招时", "social":
		return jobType == profile.Social
	}
	return false
}

func (s *Service) scorePair(ctx context.Context, id int64, target targetRun, edu education, weights jobs.Weights, model *modelSession, activeJobsOnly bool, run *jobRun) error {
	var job sqlitegen.RankJobRow
	err := s.db.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		job, err = sqlitegen.New(tx).RankJob(ctx, id)
		return err
	})
	if err != nil {
		return err
	}
	if activeJobsOnly && job.Status == "archived" {
		return nil
	}
	fields, parsed, err := loadFields(job)
	summary := job.Detail == string(jobs.Summary)
	jobType := profile.JobType(job.JobType.String)
	if jobType == "" {
		jobType = target.JobType
	}
	now := s.now()
	excludes := effectiveMemories(target.excludes, now, jobType, target.ID, false)
	employers := []string{job.Company}
	var aliases []string
	if json.Unmarshal([]byte(job.Aliases), &aliases) == nil {
		employers = append(employers, aliases...)
	}
	gate := gateInput{fields: fields, city: job.City.String, prefs: target.Prefs, education: edu,
		employers: employers, jd: job.JdText.String, excludes: excludes}
	if summary {
		gate.fields = jobs.JDFields{Cities: fields.Cities, Vague: fields.Vague}
		gate.jd = ""
	}
	needsParse := !summary && !parsed && strings.TrimSpace(cleanExternal(job.JdText.String)) != ""
	if needsParse && len(fields.Cities) == 0 {
		// 正文可能另列了可选城市，卡片城市单独不够作出排除判断。
		gate.city = ""
	}
	excluded, warnings := checkGates(gate)
	detail := jobs.ScoreDetail{Excluded: excluded, Warnings: warnings, Summary: summary, Weights: weights,
		Resume: emptyDimensions(jobs.ResumeDimensions), Target: emptyDimensions(jobs.TargetDimensions)}
	var parseModel string
	if err == nil && len(excluded) == 0 && needsParse {
		fields, parseModel, err = s.parseJob(ctx, &job, fields, model, run)
		if err == nil {
			parsed = true
			gate.fields, gate.city = fields, job.City.String
			detail.Excluded, detail.Warnings = checkGates(gate)
		}
	}
	detail.Tags = jobTags(fields, cleanExternal(job.JdText.String), summary)
	var capture scoreCapture
	models := make([]string, 0, 2)
	if len(detail.Excluded) == 0 {
		detail.Target = localTarget(job, fields, target.Target)
		jd := scoreJD(job.JdText.String, detail.Tags)
		if err == nil && !summary && jd != "" {
			likes := effectiveMemories(target.likes, now, jobType, target.ID, true)
			capture, models, err = s.modelScores(ctx, model, &detail, jd, likes)
		}
	}
	var failure contentFailure
	if err != nil {
		if !errors.As(err, &failure) {
			return err
		}
		detail.Warnings = append(detail.Warnings, jobs.Gate{Key: "score_failure", Reason: string(failure), From: "jd"})
		// 即使 JD 已解析，模型打分失败时也只保留本地依据，简历分留空。
		parseModel = ""
		capture = scoreCapture{}
	} else if parsed {
		if err := s.applyAbility(ctx, target.ID, fields.Skills, &detail); err != nil {
			return err
		}
	}
	// 评测可记录纯本地结果，正文只保留脱敏版本。
	capture.JD = model.localMask(cleanExternal(job.JdText.String))
	modelName := strings.Join(models, ",")
	version := scoreVersion
	if modelName == "" {
		modelName = parseModel
		if parseModel != "" {
			version = parseVersion
		}
	}
	if modelName == "" {
		modelName = "local"
	}
	result := ScoreRow{JobID: job.ID, TargetID: target.ID, Detail: detail,
		Model: modelName, PromptVersion: version, CreatedAt: s.now().UnixMilli()}
	if len(detail.Excluded) == 0 {
		result.ResumeScore, result.Detail.ResumeSwing = aggregate(detail.Resume, weights)
		result.TargetScore, result.Detail.TargetSwing = aggregate(detail.Target, weights)
	}
	if parsed {
		capture.ParseVersion = parseVersion
	}
	if err := s.appendScore(ctx, job, result, capture); err != nil {
		return err
	}
	if failure != "" && !run.warned {
		message := fmt.Sprintf("岗位 %d 评分失败：%s", id, failure)
		if s.log != nil {
			_ = s.log.Log(ctx, cmp.Or(model.traceID, jobs.RankTask), slog.LevelWarn, message)
		} else {
			slog.WarnContext(ctx, message)
		}
		run.warned = true
	}
	return nil
}

func (s *Service) modelScores(ctx context.Context, model *modelSession, detail *jobs.ScoreDetail, jd string, likes []string) (scoreCapture, []string, error) {
	var capture scoreCapture
	jd, err := model.mask(ctx, jd, false)
	if err != nil {
		return capture, nil, err
	}
	experiences, err := s.profile.Experiences(ctx)
	if err != nil {
		return capture, nil, err
	}
	capture.Claims, err = model.claims(ctx, experiences)
	if err != nil {
		return capture, nil, err
	}
	resume, resumeModel, err := s.assess(ctx, model, modelInput{Mode: "resume", Claims: capture.Claims}, jd, resumeSchema)
	if err != nil {
		return capture, nil, err
	}
	var company assessments
	var companyModel string
	for _, like := range likes {
		safe, err := model.mask(ctx, scoreJD(like, workTags), true)
		if err != nil {
			return capture, nil, err
		}
		if safe != "" {
			capture.Preferences = append(capture.Preferences, safe)
		}
	}
	if len(capture.Preferences) > 0 {
		company, companyModel, err = s.assess(ctx, model, modelInput{Mode: "target", Preferences: capture.Preferences}, jd, companySchema)
		if err != nil {
			return capture, nil, err
		}
	}
	// 一次调用期间删除的要点也不能留在新评分的引用里。
	current, err := s.profile.Experiences(ctx)
	if err != nil {
		return capture, nil, err
	}
	stillPresent := make(map[string]bool)
	for _, experience := range current {
		for _, claim := range experience.Claims {
			stillPresent[claim.Code] = true
		}
	}
	valid := make(map[string]bool, len(capture.Claims))
	for _, claim := range capture.Claims {
		valid[claim.Code] = stillPresent[claim.Code]
	}
	safeResume, err := model.scrubAssessments(ctx, resume, jobs.ResumeDimensions)
	if err != nil {
		return capture, nil, err
	}
	capture.ResumeOutput = &safeResume
	detail.Resume, detail.Claims = validatedDimensions(jobs.ResumeDimensions, safeResume, model.strip(jd, true), valid, true)
	if len(capture.Preferences) > 0 {
		safeCompany, err := model.scrubAssessments(ctx, company, jobs.TargetDimensions)
		if err != nil {
			return capture, nil, err
		}
		capture.CompanyOutput = &safeCompany
		dimensions, _ := validatedDimensions(jobs.TargetDimensions, safeCompany, model.strip(jd, true), nil, false)
		for i, dimension := range dimensions {
			if dimension.Key == "company_type" {
				detail.Target[i] = dimension
				break
			}
		}
	}
	capture.ScoringJD = model.strip(jd, true)
	models := make([]string, 0, 2)
	if resumeModel != "" {
		models = append(models, resumeModel)
	}
	if companyModel != "" && companyModel != resumeModel {
		models = append(models, companyModel)
	}
	return capture, models, nil
}
