package intake

import (
	"archive/zip"
	"bytes"
	"fmt"
	"strings"
	"testing"
	"unicode/utf16"

	"cv/internal/profile"
	"cv/internal/resume"
)

func TestMatchOriginal(t *testing.T) {
	for _, tt := range []struct {
		name, source, piece, actual string
		spans                       []profile.Span
	}{
		{"空白与换行", "前缀\n实现　查询\n 优化", "实现查询 优化", "实现　查询\n 优化", []profile.Span{{Start: 3, End: 12}}},
		{"全角数字与标点", "结果：延迟下降４０％。", "延迟下降40%.", "延迟下降４０％。", []profile.Span{{Start: 3, End: 11}}},
		{"项目符号", "· 处理队列\n• 回滚更新\n- 拆分任务", "- 回滚更新", "回滚更新", []profile.Span{{Start: 9, End: 13}}},
		{"PDF 断行", "使用 back-\r\n end 重试", "backend 重试", "back-\r\n end 重试", []profile.Span{{Start: 3, End: 17}}},
		{"保留 PDF 连字符", "接入 async-\nworker", "async-worker", "async-\nworker", []profile.Span{{Start: 3, End: 16}}},
		{"按顺序消耗重复项", "• 完成验证\n- 完成验证", "完成验证", "完成验证", []profile.Span{{Start: 2, End: 6}, {Start: 9, End: 13}}},
		{"Emoji 和中文", "🎯中文：测🚀试", "测🚀试", "测🚀试", []profile.Span{{Start: 5, End: 9}}},
		{"改写无匹配", "降低查询延迟", "提高查询性能", "", nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			match := newMatcher(tt.source)
			for _, want := range tt.spans {
				text, span := match.find(tt.piece, true)
				if span == nil || *span != want || text != tt.actual {
					t.Fatalf("find(%q) = %q, %+v，期望 %q, %+v", tt.piece, text, span, tt.actual, want)
				}
				js := utf16.Encode([]rune(tt.source))
				if fromJS := string(utf16.Decode(js[span.Start:span.End])); fromJS != text {
					t.Fatalf("用 UTF-16 取出的原文为 %q，期望 %q", fromJS, text)
				}
			}
			if _, span := match.find(tt.piece, true); span != nil {
				t.Fatalf("不应重复使用已消费的原文位置：%+v", span)
			}
		})
	}
}

func TestExtractDOCX(t *testing.T) {
	var data bytes.Buffer
	z := zip.NewWriter(&data)
	doc, err := z.Create("word/document.xml")
	if err != nil {
		t.Fatal(err)
	}
	_, err = fmt.Fprint(doc, `<?xml version="1.0" encoding="utf-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>后端&amp;工具</w:t><w:br/><w:t>第二行</w:t><w:instrText>EXTERNAL</w:instrText></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>项目</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>结果</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p><w:r><w:t>最后一段</w:t></w:r></w:p>
</w:body></w:document>`)
	if err != nil {
		t.Fatal(err)
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	text, err := docxText(data.Bytes())
	if err != nil || text != "后端&工具\n第二行\n项目\t结果\n最后一段" {
		t.Fatalf("DOCX 正文 = %q, %v", text, err)
	}
}

func TestExtractPDFLines(t *testing.T) {
	text, err := pdfText(resume.PDFReadback{Pages: []resume.PDFPage{
		{TextRuns: []resume.PDFTextRun{{Text: "第二行", X: 10, Y: 42}, {Text: "优化", X: 40, Y: 20.4}, {Text: "查询", X: 10, Y: 20, Width: 24}}},
		{Text: "下一页"},
	}})
	if err != nil || text != "查询 优化\n第二行\n\n下一页" {
		t.Fatalf("PDF 正文 = %q, %v", text, err)
	}
	if _, err := pdfText(resume.PDFReadback{Pages: []resume.PDFPage{{Text: "　\n"}}}); err == nil ||
		!strings.Contains(err.Error(), "这份 PDF 没有可读的文字，请改用贴文字") {
		t.Fatalf("扫描件错误 = %v", err)
	}
}
