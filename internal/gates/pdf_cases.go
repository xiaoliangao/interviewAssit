package gates

import (
	"encoding/json"
	"fmt"
	"strings"

	"cv/internal/resume"
)

func pdfCases() ([]CaseResult, error) {
	var results []CaseResult
	document := resume.Resume{
		Name: "姓名", Phone: "138 0000 0000", Email: "name@example.com",
		Projects: []resume.Entry{{
			Title: "项目", Detail: "Go / Redis",
			Items: []resume.Item{{ID: "E01", Parts: []resume.Part{{Text: "支持🫠多租户"}}}},
		}},
		Skills: []resume.Item{{ID: "S01", Parts: []resume.Part{{Text: "Go"}}}},
	}
	fixture, err := fixtures.ReadFile("testdata/pdfread.json")
	if err != nil {
		return nil, err
	}
	for _, tt := range []struct {
		name   string
		modify func(*resume.Result)
		code   string
		field  string
		item   string
		lost   string
	}{
		{name: "全部字段和字体均通过"},
		{name: "只有标记示缺字", modify: func(r *resume.Result) { r.Readback.MissingGlyphs = []string{"🫠"} },
			code: "field-readback", field: "projects[0].items[0]", item: "E01", lost: "🫠"},
		{name: "Typst 无报错却吞字", modify: func(r *resume.Result) {
			r.Readback.Pages[0].Text = strings.ReplaceAll(r.Readback.Pages[0].Text, "🫠", "")
		}, code: "field-readback", field: "projects[0].items[0]", item: "E01", lost: "🫠"},
		{name: "项目中的 Go 无法替代技能栏", modify: func(r *resume.Result) {
			r.Readback.Pages[0].Text = strings.TrimSuffix(r.Readback.Pages[0].Text, "\nGo")
		}, code: "field-readback", field: "skills[0]", item: "S01"},
		{name: "文字替换为 U+FFFD", modify: func(r *resume.Result) { r.Readback.Pages[0].Text += "\uFFFD" }, code: "garbled-text"},
		{name: "排版日志报告缺字", modify: func(r *resume.Result) { r.Diagnostics = "warning: no glyph for character" }, code: "missing-glyph"},
		{name: "未嵌入字体", modify: func(r *resume.Result) { r.Readback.Fonts[0].Embedded = false }, code: "font-embedding"},
		{name: "禁用宋体 Black", modify: func(r *resume.Result) { r.Readback.Fonts[0].Name = "ABCDEF+STSongti-SC-Black" },
			code: "font-face", field: "ABCDEF+STSongti-SC-Black"},
		{name: "页数超出", modify: func(r *resume.Result) {
			r.Readback.Pages = append(r.Readback.Pages, resume.PDFPage{})
		}, code: "pages"},
		{name: "电话未读出", modify: func(r *resume.Result) {
			r.Readback.Pages[0].Text = strings.ReplaceAll(r.Readback.Pages[0].Text, "138 0000 0000", "")
		}, code: "field-readback", field: "phone", lost: "38"},
	} {
		r := CaseResult{Name: "pdf/" + tt.name}
		var result resume.Result
		if err := json.Unmarshal(fixture, &result.Readback); err != nil {
			return nil, err
		}
		if tt.modify != nil {
			tt.modify(&result)
		}
		verdict := CheckPDF(document, result, 1)
		if tt.code == "" {
			if !verdict.Allowed {
				r.Error = fmt.Sprintf("意外拦截：%+v", verdict.Issues)
			}
			results = append(results, r)
			continue
		}
		if verdict.Allowed {
			r.Error = fmt.Sprintf("应拦截：%s", tt.code)
			results = append(results, r)
			continue
		}
		found := false
		for _, issue := range verdict.Issues {
			if issue.Code == tt.code && issue.Field == tt.field && issue.ItemID == tt.item &&
				(tt.lost == "" || strings.Contains(issue.MissingCharacters, tt.lost)) {
				found = true
				break
			}
		}
		if !found {
			r.Error = fmt.Sprintf("未报告 %s %s：%+v", tt.code, tt.field, verdict.Issues)
		}
		results = append(results, r)
	}
	return results, nil
}
