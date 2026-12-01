package main

import (
	"context"
	"errors"
	"path/filepath"
	"slices"
	"strings"

	"github.com/egoist/mygo"

	"cv/internal/profile"
)

// ProfileBinding 是资料页（经历、目标、登记、附件）和第一次打开给界面的方法（第 7 步，SET-04～09）。
// 读写都在 internal/profile；这里只加选文件的系统对话框和「在访达中显示」。
type ProfileBinding struct{ s *profile.Service }

// Catalog 是资料的字段表：目标字段、登记字段、附件种类（随 App 发布）。
type Catalog struct {
	PrefFields      []profile.PrefField     `json:"pref_fields"`
	RegistryFields  []profile.RegistryField `json:"registry_fields"`
	AttachmentKinds []string                `json:"attachment_kinds"`
}

func (p ProfileBinding) Catalog(context.Context) (Catalog, error) {
	return Catalog{profile.PrefFields, profile.RegistryFields, profile.AttachmentKinds}, nil
}

// ---- 经历 ----

func (p ProfileBinding) Experiences(ctx context.Context) ([]profile.Experience, error) {
	return p.s.Experiences(ctx)
}

func (p ProfileBinding) UpdateClaim(ctx context.Context, id int64, edit profile.ClaimEdit) error {
	return p.s.UpdateClaim(ctx, id, edit)
}

func (p ProfileBinding) DeleteClaim(ctx context.Context, id int64) error {
	return p.s.DeleteClaim(ctx, id)
}

func (p ProfileBinding) UpdateExperience(ctx context.Context, id int64, edit profile.ExperienceEdit) error {
	return p.s.UpdateExperience(ctx, id, edit)
}

func (p ProfileBinding) DeleteExperience(ctx context.Context, id int64) error {
	return p.s.DeleteExperience(ctx, id)
}

// AddEvidence 选一个证明材料（压测报告、获奖证书……），存进附件库并作为这条要点的出处。取消返回 false。
func (p ProfileBinding) AddEvidence(ctx context.Context, claimID int64) (bool, error) {
	paths, err := chooseFiles(ctx, "选择证明材料", false, evidenceFilter)
	if err != nil || len(paths) == 0 {
		return false, err
	}
	a, err := p.s.ImportAttachment(ctx, paths[0], "evidence", fileTitle(paths[0]))
	if err != nil {
		return false, err
	}
	return true, p.s.AddEvidence(ctx, claimID, a.ID)
}

func (p ProfileBinding) RemoveSource(ctx context.Context, sourceID int64) error {
	return p.s.RemoveSource(ctx, sourceID)
}

// ---- 求职目标 ----

func (p ProfileBinding) Targets(ctx context.Context) ([]profile.Target, error) {
	return p.s.Targets(ctx)
}

func (p ProfileBinding) CurrentTarget(ctx context.Context) (int64, error) {
	return p.s.CurrentTarget(ctx)
}

func (p ProfileBinding) SetCurrentTarget(ctx context.Context, id int64) error {
	return p.s.SetCurrentTarget(ctx, id)
}

func (p ProfileBinding) CreateTarget(ctx context.Context, name string, jobType profile.JobType, prefs map[string]any) (profile.Target, error) {
	return p.s.CreateTarget(ctx, name, jobType, prefs)
}

func (p ProfileBinding) UpdateTarget(ctx context.Context, id int64, edit profile.TargetEdit) error {
	return p.s.UpdateTarget(ctx, id, edit)
}

func (p ProfileBinding) ArchiveTarget(ctx context.Context, id int64) error {
	return p.s.ArchiveTarget(ctx, id)
}

// ---- 登记 ----

func (p ProfileBinding) Registry(ctx context.Context) ([]profile.RegistryEntry, error) {
	return p.s.RegistryFields(ctx)
}

// RevealRegistry 资料页点「显示」时给原值，只在本机界面上看。
func (p ProfileBinding) RevealRegistry(ctx context.Context, key string) (string, error) {
	return p.s.RevealRegistry(ctx, key)
}

func (p ProfileBinding) PutRegistry(ctx context.Context, key, value string) error {
	return p.s.PutRegistry(ctx, key, value)
}

func (p ProfileBinding) DeleteRegistry(ctx context.Context, key string) error {
	return p.s.DeleteRegistry(ctx, key)
}

func (p ProfileBinding) RemoveEducation(ctx context.Context, index int) error {
	return p.s.RemoveEducation(ctx, index)
}

// ---- 附件 ----

func (p ProfileBinding) Attachments(ctx context.Context) ([]profile.Attachment, error) {
	return p.s.Attachments(ctx, "")
}

// AddAttachments 选一个或几个文件存进附件库，种类由界面给。取消返回空。
func (p ProfileBinding) AddAttachments(ctx context.Context, kind string) ([]profile.Attachment, error) {
	if !slices.Contains(profile.AttachmentKinds, kind) {
		return nil, errors.New("附件种类有误")
	}
	filter := evidenceFilter
	if kind == "resume" {
		filter = []mygo.FileFilter{{Name: "PDF", Extensions: []string{"pdf"}}}
	}
	paths, err := chooseFiles(ctx, "添加附件", true, filter)
	if err != nil {
		return nil, err
	}
	var out []profile.Attachment
	for _, path := range paths {
		a, err := p.s.ImportAttachment(ctx, path, kind, fileTitle(path))
		if err != nil {
			return out, err
		}
		out = append(out, a)
	}
	return out, nil
}

func (p ProfileBinding) RenameAttachment(ctx context.Context, id int64, title string) error {
	return p.s.RenameAttachment(ctx, id, title)
}

func (p ProfileBinding) DeleteAttachment(ctx context.Context, id int64) error {
	return p.s.DeleteAttachment(ctx, id)
}

// RevealAttachment 在访达中显示。
func (p ProfileBinding) RevealAttachment(ctx context.Context, id int64) error {
	path, err := p.s.AttachmentPath(ctx, id)
	if err != nil {
		return err
	}
	mygo.Shell.ShowItemInFolder(path)
	return nil
}

// AttachmentPreview 附件右侧预览的内容（12-01 加）：PDF、图片读给页面，其他格式返回空。
func (p ProfileBinding) AttachmentPreview(ctx context.Context, id int64) (profile.AttachmentPreview, error) {
	return p.s.AttachmentPreview(ctx, id)
}

// OpenAttachment 用系统默认的程序打开（预览）。
func (p ProfileBinding) OpenAttachment(ctx context.Context, id int64) error {
	path, err := p.s.AttachmentPath(ctx, id)
	if err != nil {
		return err
	}
	return mygo.Shell.OpenPath(path)
}

// ---- 第一次打开 ----

func (p ProfileBinding) Onboarding(ctx context.Context) (profile.OnboardingState, error) {
	return p.s.Onboarding(ctx)
}

func (p ProfileBinding) DismissOnboarding(ctx context.Context) error {
	return p.s.DismissOnboarding(ctx)
}

// ---- 选文件 ----

var evidenceFilter = []mygo.FileFilter{
	{Name: "文档和图片", Extensions: []string{"pdf", "png", "jpg", "jpeg", "heic", "docx", "xlsx", "pptx", "zip", "txt", "md"}},
}

// chooseFiles 在发起调用的窗口上弹出选文件（12-01 改）：不给窗口时 macOS 走 App 级模态，
// 从页面调用时面板不出现、直接按取消返回，导入简历、添加附件都选不了文件
func chooseFiles(ctx context.Context, title string, multiple bool, filters []mygo.FileFilter) ([]string, error) {
	return mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: mygo.CallerWindow(ctx), Title: title, Filters: filters, Multiple: multiple})
}

// fileTitle 取文件名去掉扩展名，作附件的标题。
func fileTitle(path string) string {
	base := filepath.Base(path)
	return strings.TrimSuffix(base, filepath.Ext(base))
}
