package main

import (
	"context"

	"github.com/egoist/mygo"

	"cv/internal/intake"
)

// IntakeBinding 是建档给界面的方法（第 7 步，SET-01～03）：导入旧简历、贴文字 → 后台切分 → 草稿，
// 在导入界面勾选后确认写库。读写都在 internal/intake；这里只加选文件的系统对话框。
type IntakeBinding struct{ s *intake.Service }

// ChooseFile 选一份旧简历（PDF、Word、文本）导入。取消返回 nil。
func (b IntakeBinding) ChooseFile(ctx context.Context) (*intake.Import, error) {
	paths, err := chooseFiles(ctx, "导入简历", false, []mygo.FileFilter{
		{Name: "简历", Extensions: []string{"pdf", "docx", "txt", "md"}},
	})
	if err != nil || len(paths) == 0 {
		return nil, err
	}
	im, err := b.s.ImportFile(ctx, paths[0])
	if err != nil {
		return nil, err
	}
	return &im, nil
}

func (b IntakeBinding) Paste(ctx context.Context, text string) (intake.Import, error) {
	return b.s.Paste(ctx, text)
}

func (b IntakeBinding) ContinueWithName(ctx context.Context, id int64, name string) error {
	return b.s.ContinueWithName(ctx, id, name)
}

func (b IntakeBinding) Retry(ctx context.Context, id int64) error { return b.s.Retry(ctx, id) }

// List 还没处理完的导入（切分中、待确认、失败），最新在前。
func (b IntakeBinding) List(ctx context.Context) ([]intake.Import, error) { return b.s.Imports(ctx) }

func (b IntakeBinding) Get(ctx context.Context, id int64) (intake.ImportView, error) {
	return b.s.Get(ctx, id)
}

// Update 勾选、改参与程度，只改草稿。
func (b IntakeBinding) Update(ctx context.Context, id int64, edits []intake.Edit) error {
	return b.s.Update(ctx, id, edits)
}

func (b IntakeBinding) Confirm(ctx context.Context, id int64) (intake.Confirmed, error) {
	return b.s.Confirm(ctx, id)
}

func (b IntakeBinding) Discard(ctx context.Context, id int64) error { return b.s.Discard(ctx, id) }
