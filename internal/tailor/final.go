package tailor

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"math"
	"strings"

	"cv/internal/apply"
	"cv/internal/gates"
	"cv/internal/resume"
	"cv/internal/store/sqlitegen"
)

type FinalError struct {
	Reasons       []string         `json:"reasons"`
	Issues        []gates.PDFIssue `json:"issues,omitempty"`
	OverflowLines int              `json:"overflow_lines,omitempty"`
}

func (e *FinalError) Error() string {
	return apply.ErrNotFinal.Error() + "：" + strings.Join(e.Reasons, "；")
}
func (e *FinalError) Unwrap() error { return apply.ErrNotFinal }

func (s *Service) Final(ctx context.Context, versionID int64) (apply.ResumeFile, error) {
	row, err := s.row(ctx, versionID)
	if err != nil {
		return apply.ResumeFile{}, err
	}
	_, result, err := s.final(ctx, row)
	if err != nil {
		return apply.ResumeFile{}, err
	}
	engine := strings.Fields(result.TypstVersion)
	return apply.ResumeFile{
		VersionID: versionID, PDF: result.PDF, TypstSource: result.Source, TemplateVersion: result.TemplateVersion,
		EngineVersion: strings.Join(engine[:min(2, len(engine))], "-"), Pages: result.PageCount,
	}, nil
}

func (s *Service) final(ctx context.Context, row sqlitegen.ResumeVersion) (renderInput, resume.Result, error) {
	input, err := s.renderInput(ctx, row)
	if err != nil {
		return input, resume.Result{}, err
	}
	var marked []string
	foreachLine(&input.content, func(_ apply.TextKind, line *Line) {
		if line.Status == Marked || (line.Status != Deleted && len(line.Findings) > 0) {
			marked = append(marked, line.ID)
		}
	})
	if len(marked) > 0 {
		return input, resume.Result{}, &FinalError{Reasons: []string{"请处理标记的行：" + strings.Join(marked, "、")}}
	}
	options := resume.Options{Template: row.Template, TargetPages: int(row.PageTarget)}
	result, err := s.Renderer.Render(ctx, input.document, options, s.ReadPDF)
	if err != nil {
		if ctx.Err() != nil {
			return input, result, ctx.Err()
		}
		return input, result, &FinalError{Reasons: []string{"无法排版或回读 PDF，请检查模板字体或重试。"}}
	}
	verdict := gates.CheckPDF(input.document, result, options.TargetPages)
	if !verdict.Allowed {
		failure := &FinalError{Issues: verdict.Issues, OverflowLines: result.OverflowLines}
		for _, issue := range verdict.Issues {
			reason := explainIssue(issue, result.OverflowLines)
			failure.Reasons = append(failure.Reasons, reason)
		}
		for i := range failure.Issues {
			if failure.Issues[i].ItemID == "" {
				failure.Issues[i].MissingCharacters = ""
			}
		}
		return input, result, failure
	}
	current, err := s.row(ctx, row.ID)
	if err != nil {
		return input, result, err
	}
	if current.UpdatedAt != row.UpdatedAt {
		return input, result, ErrChanged
	}
	return input, result, nil
}

func explainIssue(issue gates.PDFIssue, overflowLines int) string {
	switch issue.Code {
	case "pages":
		return fmt.Sprintf("收紧两档后还多 %d 行", overflowLines)
	case "font-embedding":
		return "PDF 中有字体未嵌入"
	case "font-face":
		return "PDF 使用了版式之外的字体 " + issue.Field
	case "garbled-text":
		return "PDF 回读有乱码"
	case "missing-glyph":
		return "版式字体缺字"
	case "required-field":
		return "缺少" + fieldLabel(issue.Field)
	case "field-readback":
		if issue.ItemID != "" {
			if issue.MissingCharacters != "" {
				return fmt.Sprintf("要点行 %s 缺字 %q", issue.ItemID, issue.MissingCharacters)
			}
			return "无法读出要点行 " + issue.ItemID
		}
		// 错误可进入任务日志，联系方式只注明字段。
		return "无法读出字段 " + fieldLabel(issue.Field)
	default:
		return "PDF 回读有未通过的字段"
	}
}

func fieldLabel(field string) string {
	switch field {
	case "name":
		return "姓名"
	case "phone":
		return "电话"
	case "email":
		return "邮箱"
	default:
		return field
	}
}

func (s *Service) FirstPage(ctx context.Context, versionID int64, maskContacts bool) ([]byte, error) {
	row, err := s.row(ctx, versionID)
	if err != nil {
		return nil, err
	}
	input, final, err := s.final(ctx, row)
	if err != nil {
		return nil, err
	}
	body, err := s.Renderer.FirstPagePNG(ctx, final)
	if err != nil || !maskContacts {
		return body, err
	}
	preview, err := s.Renderer.CompileAtDensity(ctx, input.document, resume.Options{
		Template: row.Template, TargetPages: int(row.PageTarget), Preview: true,
	}, final.Density, s.ReadPDF)
	if err != nil {
		return nil, &FinalError{Reasons: []string{"无法读取首页的联系方式位置。"}}
	}
	return maskFirstPage(body, preview.Readback)
}

func maskFirstPage(body []byte, pdf resume.PDFReadback) ([]byte, error) {
	if len(pdf.Pages) == 0 || pdf.Pages[0].Width <= 0 || pdf.Pages[0].Height <= 0 {
		return nil, &FinalError{Reasons: []string{"无法读取首页尺寸。"}}
	}
	pos := linkPositions(pdf)
	canvas, err := png.Decode(bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	out := image.NewRGBA(canvas.Bounds())
	draw.Draw(out, out.Bounds(), canvas, canvas.Bounds().Min, draw.Src)
	width, height := pdf.Pages[0].Width, pdf.Pages[0].Height
	scaleX := float64(out.Bounds().Dx()) / width
	scaleY := float64(out.Bounds().Dy()) / height
	for _, key := range []string{"contact-phone", "contact-email"} {
		masked := false
		for _, rect := range mergeRects(pos.lines[key]) {
			if rect.Page != 1 {
				continue
			}
			b := rect.Bounds
			box := image.Rect(
				int(math.Floor(b[0]*scaleX)), int(math.Floor(b[1]*scaleY)),
				int(math.Ceil(b[2]*scaleX)), int(math.Ceil(b[3]*scaleY)),
			).Intersect(out.Bounds())
			if box.Empty() {
				continue
			}
			draw.Draw(out, box, image.NewUniform(color.RGBA{R: 25, G: 25, B: 25, A: 255}), image.Point{}, draw.Src)
			masked = true
		}
		if !masked {
			return nil, &FinalError{Reasons: []string{"首页缺少可打码的电话或邮箱位置。"}}
		}
	}
	var output bytes.Buffer
	if err := png.Encode(&output, out); err != nil {
		return nil, err
	}
	return output.Bytes(), nil
}
