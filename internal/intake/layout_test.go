package intake

import (
	"encoding/json"
	"os"
	"testing"

	"cv/internal/resume"
)

func TestPDFReadingOrder(t *testing.T) {
	run := func(text string, x, y, width float64) resume.PDFTextRun {
		return resume.PDFTextRun{Text: text, X: x, Y: y, Width: width, Height: 9.6}
	}
	for _, tt := range []struct {
		name string
		runs []resume.PDFTextRun
		want string
	}{
		{
			"5pt 栏缝，右栏先起排且一行基线重合",
			[]resume.PDFTextRun{
				run("工作经历", 195, 44, 365), run("姓名", 29, 185, 30),
				run("岗位", 195, 185.5, 80), run("教育经历", 29, 199, 161),
				run("项目", 195, 213, 130), run("技能", 29, 225, 50),
			},
			"姓名\n教育经历\n技能\n\n工作经历\n岗位\n项目",
		},
		{
			"通栏页眉紧贴两栏正文",
			[]resume.PDFTextRun{
				run("右乙", 195, 84, 200), run("左乙", 29, 72, 161),
				run("右丙", 195, 102, 200), run("姓名", 29, 43, 531),
				run("左丙", 29, 94, 161), run("右甲", 195, 58, 200),
				run("左甲", 29, 56, 161),
			},
			"姓名\n\n左甲\n左乙\n左丙\n\n右甲\n右乙\n右丙",
		},
		{
			"宽间距标签和值",
			[]resume.PDFTextRun{
				run("电话", 29, 20, 20), run("138 0000 0000", 195, 20.4, 80),
				run("语言", 29, 47, 20), run("Java、Go", 195, 46, 55),
				run("工具", 29, 74, 20), run("Git", 195, 76, 20),
			},
			"电话 138 0000 0000\n语言 Java、Go\n工具 Git",
		},
		{
			"带正文的单栏标题和右对齐日期",
			[]resume.PDFTextRun{
				run("实习", 29, 20, 20), run("2023.09", 500, 20, 50),
				run("处理订单", 29, 34, 60), run("项目", 29, 74, 20),
				run("2024.07", 500, 75.8, 50), run("改进查询", 29, 88, 60),
				run("获奖", 29, 120, 20), run("2025", 520, 120, 30),
			},
			"实习 2023.09\n处理订单\n项目 2024.07\n改进查询\n获奖 2025",
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got := PDFPageText(resume.PDFPage{TextRuns: tt.runs})
			if got != tt.want {
				t.Fatalf("抽取正文 = %q，期望 %q", got, tt.want)
			}
		})
	}
}

// 回读来自 bun pagescripts/pdfread-cli.ts docs/reference/resume-latex/twocol/main.pdf。
func TestPDFTextTwoColumnSample(t *testing.T) {
	raw, err := os.ReadFile("testdata/twocol.json")
	if err != nil {
		t.Fatal(err)
	}
	var pdf resume.PDFReadback
	if err := json.Unmarshal(raw, &pdf); err != nil {
		t.Fatal(err)
	}
	got, err := pdfText(pdf)
	if err != nil {
		t.Fatal(err)
	}
	want, err := os.ReadFile("testdata/twocol.txt")
	if err != nil {
		t.Fatal(err)
	}
	if got+"\n" != string(want) {
		t.Fatalf("抽取正文有变化：\n%s", got)
	}
}
