package main

// 简历页（原型 r11/resume、resume-format、resume-overflow；APP-06、35）：左边母版和定制版本，右边预览就是排好的 PDF，
// 叠「和母版不同」的浅灰底和朱红标记；点标记三选一；工具栏换模板、改目标页数、定稿。

import (
	"context"
	"errors"
	"os"
	"strings"

	"cv/internal/applications"
	"cv/internal/apply"
	"cv/internal/tailor"

	"github.com/egoist/mygo"
)

type ResumeBinding struct{ c *core }

// ResumeRow 是列表里的一份定制版：岗位和投递状态跟着版本一起给。
type ResumeRow struct {
	ID            int64  `json:"id"`
	JobID         int64  `json:"job_id"`
	Company       string `json:"company"`
	Title         string `json:"title"`
	Status        string `json:"status"` // 投递状态；没有投递为空
	Frozen        bool   `json:"frozen"`
	Marks         int    `json:"marks"` // 还没处理的朱红标记
	MasterUpdated bool   `json:"master_updated"`
	UpdatedAt     int64  `json:"updated_at"`
}

type ResumeList struct {
	Master   *ResumeMaster `json:"master"`
	Tailored []ResumeRow   `json:"tailored"`
}

type ResumeMaster struct {
	ID        int64 `json:"id"`
	Pages     int   `json:"pages"`
	UpdatedAt int64 `json:"updated_at"`
}

func (b ResumeBinding) tailor() (*tailor.Service, error) {
	if b.c.Tailor == nil {
		return nil, errors.New("简历服务尚未就绪")
	}
	return b.c.Tailor, nil
}

// List 是当前方向的母版和定制版本，新的在前。
func (b ResumeBinding) List(ctx context.Context) (ResumeList, error) {
	t, err := b.tailor()
	if err != nil {
		return ResumeList{}, err
	}
	target, err := b.c.Profile.CurrentTarget(ctx)
	if err != nil || target == 0 {
		return ResumeList{Tailored: []ResumeRow{}}, err
	}
	out := ResumeList{Tailored: []ResumeRow{}}
	if master, err := t.Master(ctx, target); err == nil {
		out.Master = &ResumeMaster{ID: master.ID, Pages: master.Pages, UpdatedAt: master.UpdatedAt}
	} else {
		return out, err
	}
	versions, err := t.List(ctx, target, 0)
	if err != nil {
		return out, err
	}
	status := map[int64]string{}
	if b.c.Applications != nil {
		if apps, err := b.c.Applications.List(ctx, applications.ListFilter{TargetID: target, Limit: 200}); err == nil {
			for _, a := range apps {
				status[a.JobID] = string(a.Status)
			}
		}
	}
	for _, v := range versions {
		if v.Kind != "tailored" || v.JobID == nil {
			continue
		}
		row := ResumeRow{
			ID: v.ID, JobID: *v.JobID, Frozen: v.FrozenAt != nil, MasterUpdated: v.MasterUpdated,
			UpdatedAt: v.UpdatedAt, Status: status[*v.JobID], Marks: openMarks(v.Content),
		}
		if job, err := b.c.Jobs.Get(ctx, *v.JobID); err == nil {
			row.Company, row.Title = job.Company, job.Title
		}
		out.Tailored = append(out.Tailored, row)
	}
	return out, nil
}

// openMarks 数一份简历里还没处理的标记（定稿前要清零）。
func openMarks(c tailor.Content) int {
	lines := append(append([]tailor.Line{}, c.Summary...), c.Skills...)
	for _, s := range c.Sections {
		lines = append(lines, s.Lines...)
	}
	n := 0
	for _, l := range lines {
		if l.Status == tailor.Marked {
			n++
		}
	}
	return n
}

func (b ResumeBinding) Preview(ctx context.Context, id int64) (tailor.PreviewResult, error) {
	t, err := b.tailor()
	if err != nil {
		return tailor.PreviewResult{}, err
	}
	return t.Preview(ctx, id)
}

func (b ResumeBinding) Templates() ([]tailor.FormatOption, error) {
	t, err := b.tailor()
	if err != nil {
		return nil, err
	}
	return t.Templates(), nil
}

func (b ResumeBinding) SetFormat(ctx context.Context, id int64, template string, pages int) error {
	t, err := b.tailor()
	if err != nil {
		return err
	}
	return t.SetFormat(ctx, id, template, pages)
}

func (b ResumeBinding) ReturnOriginal(ctx context.Context, id int64, lineID string) error {
	t, err := b.tailor()
	if err != nil {
		return err
	}
	return t.ReturnOriginal(ctx, id, lineID)
}

func (b ResumeBinding) ReleaseOnce(ctx context.Context, id int64, mark tailor.MarkRef) error {
	t, err := b.tailor()
	if err != nil {
		return err
	}
	return t.ReleaseOnce(ctx, id, mark)
}

func (b ResumeBinding) ConfirmClaim(ctx context.Context, id int64, confirmation tailor.ClaimConfirmation) error {
	t, err := b.tailor()
	if err != nil {
		return err
	}
	return t.ConfirmClaim(ctx, id, confirmation)
}

func (b ResumeBinding) SyncMaster(ctx context.Context, id int64) error {
	t, err := b.tailor()
	if err != nil {
		return err
	}
	return t.SyncMaster(ctx, id)
}

// Tailor 为这个岗位排一个定制简历任务，返回任务编号（岗位页「定制简历」）。
func (b ResumeBinding) Tailor(ctx context.Context, jobID int64) (int64, error) {
	t, err := b.tailor()
	if err != nil {
		return 0, err
	}
	target, err := b.c.Profile.CurrentTarget(ctx)
	if err != nil {
		return 0, err
	}
	return t.EnqueueDraft(ctx, tailor.DraftParams{JobID: jobID, TargetID: target})
}

// FinalResult 是「定稿」的结果：不能定稿时列出原因；能定稿时存一份 PDF 到你选的位置（取消也算定稿通过）。
type FinalResult struct {
	OK            bool     `json:"ok"`
	Reasons       []string `json:"reasons"`
	OverflowLines int      `json:"overflow_lines"`
	SavedTo       string   `json:"saved_to"`
}

func (b ResumeBinding) Final(ctx context.Context, id int64, name string) (FinalResult, error) {
	t, err := b.tailor()
	if err != nil {
		return FinalResult{}, err
	}
	file, err := t.Final(ctx, id)
	var failed *tailor.FinalError
	if errors.As(err, &failed) {
		// Reasons 已是写好的、能直接显示的原因（含 PDF 回读的问题）
		return FinalResult{Reasons: append([]string{}, failed.Reasons...), OverflowLines: failed.OverflowLines}, nil
	}
	if errors.Is(err, apply.ErrNotFinal) {
		return FinalResult{Reasons: []string{err.Error()}}, nil
	}
	if err != nil {
		return FinalResult{}, err
	}
	// 在发起调用的窗口上选位置另存一份（12-01 改）：SaveCopy 不带窗口，macOS 上面板不出现、按取消返回
	name = strings.NewReplacer("/", "-", ":", "-").Replace(strings.TrimSpace(name))
	if name == "" {
		name = "简历"
	}
	saved, err := mygo.Dialog.Save(mygo.SaveDialogOptions{
		Parent: mygo.CallerWindow(ctx), Title: "保存简历", DefaultPath: name + ".pdf",
		Filters: []mygo.FileFilter{{Name: "PDF", Extensions: []string{"pdf"}}},
	})
	if err != nil {
		return FinalResult{}, err
	}
	if saved == "" { // 取消另存：已定稿，只是没存一份出来
		return FinalResult{OK: true, Reasons: []string{}}, nil
	}
	if err := os.WriteFile(saved, file.PDF, 0o644); err != nil {
		return FinalResult{}, err
	}
	return FinalResult{OK: true, Reasons: []string{}, SavedTo: saved}, nil
}

// LineClaim 是这一行引用的一条要点：「属实，补进经历要点」时在它上面改。
type LineClaim struct {
	Code string `json:"code"`
	Text string `json:"text"`
}

// LineClaims 列出这一行引用的要点和当前文字（只在本机，不经模型）。
func (b ResumeBinding) LineClaims(ctx context.Context, id int64, lineID string) ([]LineClaim, error) {
	t, err := b.tailor()
	if err != nil {
		return nil, err
	}
	v, err := t.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	var codes []string
	lines := append(append([]tailor.Line{}, v.Content.Summary...), v.Content.Skills...)
	for _, s := range v.Content.Sections {
		lines = append(lines, s.Lines...)
	}
	for _, l := range lines {
		if l.ID == lineID {
			codes = l.ClaimCodes
		}
	}
	experiences, err := b.c.Profile.Experiences(ctx)
	if err != nil {
		return nil, err
	}
	text := map[string]string{}
	for _, e := range experiences {
		for _, c := range e.Claims {
			text[c.Code] = c.Text
		}
	}
	out := []LineClaim{}
	for _, code := range codes {
		if t, ok := text[code]; ok {
			out = append(out, LineClaim{Code: code, Text: t})
		}
	}
	return out, nil
}
