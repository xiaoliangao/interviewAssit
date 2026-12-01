package tailor

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strconv"
	"strings"

	"cv/internal/apply"
	"cv/internal/core/llmcall"
	"cv/internal/jobs"
	"cv/internal/llm"
	"cv/internal/llm/redact"
	"cv/internal/profile"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
	resumetailor "cv/skills/resume-tailor"
)

const PromptVersion = "resume-tailor-v1"

var draftSchema = json.RawMessage(`{
 "$defs":{"line":{"type":"object","additionalProperties":false,"required":["id","text","claim_codes","op"],"properties":{
 "id":{"type":"string","minLength":1,"maxLength":40},"text":{"type":"string","maxLength":1600},
 "claim_codes":{"type":"array","uniqueItems":true,"maxItems":16,"items":{"type":"string","pattern":"^E[0-9]+$"}},
 "op":{"enum":["keep","delete","reorder","reword","merge"]}}}},
 "type":"object","additionalProperties":false,"required":["lines","summary","skills"],"properties":{
 "lines":{"type":"array","maxItems":200,"items":{"$ref":"#/$defs/line"}},
 "summary":{"type":"array","maxItems":12,"items":{"$ref":"#/$defs/line"}},
 "skills":{"type":"array","maxItems":32,"items":{"$ref":"#/$defs/line"}}}}`)

var reviewSchema = json.RawMessage(`{
 "type":"object","additionalProperties":false,"required":["edits"],"properties":{
 "edits":{"type":"array","maxItems":200,"items":{"type":"object","additionalProperties":false,"required":["id","action","text","reason"],
 "properties":{"id":{"type":"string","minLength":1},"action":{"enum":["downgrade","delete"]},
 "text":{"type":"string","maxLength":1600},"reason":{"type":"string","maxLength":500}}}}}}`)

type modelLine struct {
	ID         string       `json:"id"`
	Text       string       `json:"text"`
	ClaimCodes []string     `json:"claim_codes"`
	Op         apply.LineOp `json:"op"`
}

type draftOutput struct {
	Lines   []modelLine `json:"lines"`
	Summary []modelLine `json:"summary"`
	Skills  []modelLine `json:"skills"`
}

type reviewEdit struct {
	ID     string `json:"id"`
	Action string `json:"action"`
	Text   string `json:"text"`
	Reason string `json:"reason"`
}

type reviewOutput struct {
	Edits []reviewEdit `json:"edits"`
}

type promptClaim struct {
	Code         string              `json:"code"`
	Text         string              `json:"text"`
	ExperienceID int64               `json:"experience_id"`
	Involvement  profile.Involvement `json:"involvement"`
	HasMetric    bool                `json:"has_metric"`
	Backed       bool                `json:"backed"`
}

type repairLine struct {
	Kind     apply.TextKind  `json:"kind"`
	Line     modelLine       `json:"line"`
	Findings []apply.Finding `json:"findings"`
}

type draftContext struct {
	base   Content
	m      materials
	jd     string
	task   *tasks.Task
	prompt llm.Part
}

func (s *Service) Tailor(ctx context.Context, jobID, targetID int64) (int64, error) {
	return s.tailor(ctx, DraftParams{JobID: jobID, TargetID: targetID}, nil)
}

func (s *Service) tailor(ctx context.Context, params DraftParams, task *tasks.Task) (int64, error) {
	if params.JobID <= 0 || params.TargetID < 0 || s.Caller == nil || s.Profile == nil || s.Jobs == nil || s.Gate == nil || s.Registry == nil {
		return 0, errors.New("定制简历的参数或依赖不完整")
	}
	master, err := s.masterRow(ctx, params.TargetID)
	if err != nil {
		return 0, err
	}
	raw, err := decodeContent(master.Content)
	if err != nil {
		return 0, err
	}
	m, err := s.materials(ctx)
	if err != nil {
		return 0, err
	}
	base := baseline(raw, m)
	if len(base.ClaimIDs) == 0 {
		return 0, errors.New("请先在母版选入已确认的经历要点")
	}
	job, err := s.Jobs.Get(ctx, params.JobID)
	if err != nil {
		return 0, err
	}
	jd := strings.TrimSpace(m.safe(job.JD))
	if jd == "" {
		return 0, errors.New("这个岗位没有可用于定制的岗位描述")
	}
	dc := draftContext{base: base, m: m, jd: jd, task: task}
	var claims []promptClaim
	for _, section := range base.Sections {
		for _, line := range section.Lines {
			source := m.claims[line.ID]
			claims = append(claims, promptClaim{Code: line.ID, Text: source.promptText, ExperienceID: source.experience.ID,
				Involvement: source.claim.Involvement, HasMetric: source.claim.HasMetric, Backed: source.claim.Backed})
		}
	}
	dc.prompt = jsonPart(struct {
		Claims []promptClaim `json:"claims"`
		Master []Section     `json:"master_sections"`
	}{claims, base.Sections})
	tasks.SetProgress(ctx, "正在起草简历")
	var draft draftOutput
	if err := s.call(ctx, dc, llm.TaskResumeRewrite, "执行起草步骤。", draftSchema, nil, &draft); err != nil {
		return 0, fmt.Errorf("起草简历：%w", err)
	}
	draft = dc.cleanDraft(draft)
	tasks.SetProgress(ctx, "正在审稿")
	var review reviewOutput
	if err := s.call(ctx, dc, llm.TaskResumeReview, "只执行审稿步骤。", reviewSchema, []llm.Part{jsonPart(draft)}, &review); err != nil {
		return 0, fmt.Errorf("审稿：%w", err)
	}
	applyReview(&draft, review, m)
	content := s.checkDraft(ctx, dc, draft)
	var repairs []repairLine
	foreachLine(&content, func(kind apply.TextKind, line *Line) {
		if line.Status == Marked {
			repairs = append(repairs, repairLine{kind, modelLine{line.ID, line.Text, line.ClaimCodes, line.Op}, line.Findings})
		}
	})
	if len(repairs) > 0 {
		tasks.SetProgress(ctx, "正在重写需核对的行")
		var rewrite draftOutput
		err := s.call(ctx, dc, llm.TaskResumeRewrite, "仅重写以下退回的行。", draftSchema, []llm.Part{
			jsonPart(map[string][]repairLine{"repair": repairs}),
		}, &rewrite)
		if err != nil {
			return 0, fmt.Errorf("重写简历：%w", err)
		}
		s.applyRepairs(ctx, dc, &content, dc.cleanDraft(rewrite))
	}
	content.ClaimIDs = usedClaims(content, m)
	job.ID = params.JobID
	return s.insertDraft(ctx, dc, master, job, content)
}

func (s *Service) call(ctx context.Context, dc draftContext, task llm.Task, instruction string, schema json.RawMessage, extra []llm.Part, out any) error {
	parts := []llm.Part{
		jsonPart(struct {
			JD string `json:"external_jd"`
		}{dc.jd}),
		dc.prompt,
	}
	parts = append(parts, extra...)
	req := llmcall.Request{
		Background: true,
		Scope:      redact.Scope{Kind: redact.ScopeTask},
		Call: llm.CallRequest{
			Task: task, PromptVersion: PromptVersion, OutputSchema: schema, MaxTokens: 10000,
			SystemPrompt: resumetailor.Guide() + "\n" + instruction + "\n越级词：" + strings.Join(s.Gate.OverclaimWords(), "、"),
			Messages:     []llm.Message{{Role: llm.RoleUser, Parts: parts}},
		},
	}
	if dc.task != nil {
		req.Scope.ID = dc.task.ID
		req.Call.TaskID, req.Call.TraceID = &dc.task.ID, dc.task.TraceID
	}
	result, err := s.Caller.Call(ctx, req)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(result.JSON, out); err != nil {
		return errors.New("模型没有返回有效的简历数据")
	}
	if s.Log != nil {
		_ = s.Log(ctx, req.Call.TraceID, slog.LevelInfo, fmt.Sprintf("%s 使用 %s/%s（%s）", task, result.Model.Provider, result.Model.Model, PromptVersion))
	}
	return nil
}

func jsonPart(v any) llm.Part {
	data, _ := json.Marshal(v)
	return llm.Part{Text: string(data)}
}

func (dc draftContext) cleanDraft(d draftOutput) draftOutput {
	for _, lines := range [][]modelLine{d.Lines, d.Summary, d.Skills} {
		for i := range lines {
			lines[i].Text = strings.TrimSpace(dc.m.safe(lines[i].Text))
		}
	}
	return d
}

// 审稿只能替换列出的措辞。同一条的事实、限定语和数字原样保留。
var weaker = map[string][]string{
	"从零搭建": {"搭建", "参与搭建"}, "独立完成": {"参与完成", "协助完成"},
	"主导": {"负责", "参与", "协助"}, "负责": {"参与", "协助"}, "参与": {"协助"},
	"精通": {"熟悉", "了解"}, "熟练掌握": {"熟悉", "了解"}, "熟悉": {"了解"},
	"正式上线": {"上线", "原型", "演示", "计划"}, "上线": {"原型", "演示", "计划"},
	"落地": {"原型", "演示", "计划"}, "实现": {"设计", "计划"}, "原型": {"计划"}, "演示": {"计划"},
}
var strongWords = regexp.MustCompile("从零搭建|独立完成|熟练掌握|正式上线|主导|负责|参与|精通|熟悉|上线|落地|实现|原型|演示")

func isDowngrade(old, next string) bool {
	if old == next {
		return false
	}
	var pattern strings.Builder
	pattern.WriteString("(?s)^")
	start := 0
	for _, place := range strongWords.FindAllStringIndex(old, -1) {
		pattern.WriteString(regexp.QuoteMeta(old[start:place[0]]))
		word := old[place[0]:place[1]]
		pattern.WriteString("(?:" + word + "|" + strings.Join(weaker[word], "|") + ")")
		start = place[1]
	}
	pattern.WriteString(regexp.QuoteMeta(old[start:]))
	pattern.WriteString("$")
	return regexp.MustCompile(pattern.String()).MatchString(next)
}

func applyReview(d *draftOutput, review reviewOutput, m materials) {
	edits := make(map[string]reviewEdit)
	for _, edit := range review.Edits {
		if _, seen := edits[edit.ID]; !seen {
			edits[edit.ID] = edit
		}
	}
	for _, lines := range [][]modelLine{d.Lines, d.Summary, d.Skills} {
		for i := range lines {
			line := &lines[i]
			edit, ok := edits[line.ID]
			if !ok || line.Op == apply.OpDelete {
				continue
			}
			text := strings.TrimSpace(m.safe(edit.Text))
			switch {
			case edit.Action == "delete" && text == "":
				line.Op = apply.OpDelete
			case edit.Action == "downgrade" && isDowngrade(line.Text, text):
				line.Text = text
				if line.Op == apply.OpKeep || line.Op == apply.OpReorder {
					line.Op = apply.OpReword
				}
			}
		}
	}
}

func (s *Service) insertDraft(ctx context.Context, dc draftContext, master sqlitegen.ResumeVersion, job jobs.JobView, content Content) (int64, error) {
	content.MasterRevision = revision(dc.base)
	content.MasterOrder = masterOrder(dc.base)
	data, err := json.Marshal(content)
	if err != nil {
		return 0, err
	}
	now := s.Now().UnixMilli()
	var id int64
	err = s.write(ctx, func(q *sqlitegen.Queries) ([]store.Change, error) {
		if dc.task != nil {
			raw, err := q.TailorTaskResult(ctx, draftResultKey(dc.task.ID))
			if err == nil {
				id, err = strconv.ParseInt(raw, 10, 64)
				return nil, err
			}
			if !errors.Is(err, sql.ErrNoRows) {
				return nil, err
			}
		}
		title := strings.TrimSpace(dc.m.safe(job.Title))
		if title == "" {
			title = "定制简历"
		}
		row, err := q.TailorInsert(ctx, sqlitegen.TailorInsertParams{
			TargetID: master.TargetID, ParentID: nullID(master.ID), JobID: nullID(job.ID), Title: title,
			Content: string(data), PageTarget: master.PageTarget, Template: master.Template, CreatedAt: now, UpdatedAt: now,
		})
		if err != nil {
			return nil, err
		}
		if dc.task != nil {
			if err := q.TailorTaskPutResult(ctx, sqlitegen.TailorTaskPutResultParams{
				Key: draftResultKey(dc.task.ID), Value: strconv.FormatInt(row.ID, 10), UpdatedAt: now,
			}); err != nil {
				return nil, err
			}
		}
		id = row.ID
		return changes(id), nil
	})
	return id, err
}

func usedClaims(content Content, m materials) []int64 {
	ids := []int64{}
	seen := make(map[int64]bool)
	foreachLine(&content, func(_ apply.TextKind, line *Line) {
		if line.Status == Deleted {
			return
		}
		for _, code := range line.ClaimCodes {
			if source, ok := m.claims[code]; ok && !seen[source.claim.ID] {
				ids = append(ids, source.claim.ID)
				seen[source.claim.ID] = true
			}
		}
	})
	return ids
}
