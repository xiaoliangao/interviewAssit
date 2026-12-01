package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unicode"

	"cv/internal/gates"
	"cv/internal/resume"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run() error {
	bun := flag.String("bun", "", "Bun 可执行文件的绝对路径")
	binary := flag.String("typst", "", "随附的 Typst 可执行文件路径")
	output := flag.String("output", "", "保存验收 PDF 的目录")
	process := flag.Bool("process", false, "验证 30 秒期限、单进程和临时目录")
	flag.Parse()

	ctx := context.Background()
	root, err := os.Getwd()
	if err != nil {
		return err
	}
	typst := resume.BundledTypst(root)
	if *binary != "" {
		typst = *binary
	}
	if *output != "" {
		if err := os.MkdirAll(*output, 0700); err != nil {
			return err
		}
	}
	renderer, err := resume.NewRenderer(ctx, typst, resume.PlatformFontPaths())
	if err != nil {
		return err
	}
	reader := func(ctx context.Context, pdf []byte) (resume.PDFReadback, error) {
		return readPDF(ctx, *bun, pdf)
	}
	sample, err := loadSample("sample")
	if err != nil {
		return err
	}
	long, err := loadSample("long2")
	if err != nil {
		return err
	}

	for _, layout := range renderer.Templates() {
		if !layout.Available {
			return fmt.Errorf("%s 缺少系统字体：%v", layout.Key, layout.MissingFonts)
		}
		for _, item := range []struct {
			name     string
			document resume.Resume
		}{{"sample", sample}, {"long2", long}} {
			if err := checkPair(ctx, renderer, reader, layout.Key, item.name, item.document, *output); err != nil {
				return err
			}
		}
		if err := checkEdges(ctx, renderer, reader, layout, sample); err != nil {
			return fmt.Errorf("%s：%w", layout.Key, err)
		}
	}
	if err := checkMissingFont(ctx, typst, sample, reader); err != nil {
		return err
	}
	if *process {
		return checkProcess(ctx, sample, reader)
	}
	return nil
}

func loadSample(name string) (resume.Resume, error) {
	var document resume.Resume
	raw, err := os.ReadFile(filepath.Join("internal/resume/testdata", name+".json"))
	if err != nil {
		return document, err
	}
	err = json.Unmarshal(raw, &document)
	return document, err
}

func readPDF(ctx context.Context, bun string, pdf []byte) (resume.PDFReadback, error) {
	cmd := exec.CommandContext(ctx, bun, "pagescripts/pdfread-cli.ts", "-")
	cmd.Stdin = bytes.NewReader(pdf)
	out, err := cmd.Output()
	if failure, ok := err.(*exec.ExitError); ok {
		return resume.PDFReadback{}, fmt.Errorf("pdf.js：%w：%s", err, failure.Stderr)
	}
	if err != nil {
		return resume.PDFReadback{}, err
	}
	var result resume.PDFReadback
	err = json.Unmarshal(out, &result)
	return result, err
}

func checkPair(ctx context.Context, renderer *resume.Renderer, reader resume.ReadPDF, key, label string, document resume.Resume, output string) error {
	opts := resume.Options{Template: key, TargetPages: 1}
	results := make([]resume.Result, 0, 2)
	for _, mode := range []string{"preview", "final"} {
		opts.Preview = mode == "preview"
		result, err := renderer.Render(ctx, document, opts, reader)
		if err != nil {
			return fmt.Errorf("%s %s %s：%w", key, label, mode, err)
		}
		verdict := gates.CheckPDF(document, result, opts.TargetPages)
		printResult(key, label, mode, result, verdict)
		if err := checkVerdict(result, verdict); err != nil {
			return fmt.Errorf("%s %s %s：%w", key, label, mode, err)
		}
		if label == "sample" && (result.Density != 0 || result.PageCount != 1) {
			return fmt.Errorf("%s 普通样例应按原样排成一页", key)
		}
		if len(result.Attempts) != result.Density+1 || result.TemplateVersion != key+"@1" ||
			!strings.HasPrefix(result.TypstVersion, "typst 0.15.1 ") ||
			!bytes.HasPrefix(result.Source, []byte("#let data = json(bytes(")) {
			return fmt.Errorf("%s 的排版档位或冻结元数据无效", key)
		}
		results = append(results, result)
		if output != "" {
			name := key + ".pdf"
			if label == "long2" {
				name = key + "-long2.pdf"
			}
			if mode == "preview" {
				name = strings.TrimSuffix(name, ".pdf") + "-preview.pdf"
			}
			if err := os.WriteFile(filepath.Join(output, name), result.PDF, 0600); err != nil {
				return err
			}
		}
	}
	if err := checkMarks(document, results[0], results[1]); err != nil {
		return fmt.Errorf("%s %s：%w", key, label, err)
	}
	return nil
}

func checkVerdict(result resume.Result, verdict gates.PDFVerdict) error {
	if result.PageCount <= 1 && verdict.Allowed {
		return nil
	}
	if result.PageCount > 1 && result.Density == 2 && result.OverflowLines > 0 &&
		len(verdict.Issues) == 1 && verdict.Issues[0].Code == "pages" {
		return nil
	}
	return fmt.Errorf("回读结果异常：%+v", verdict.Issues)
}

func printResult(key, label, mode string, result resume.Result, verdict gates.PDFVerdict) {
	var attempts, timings strings.Builder
	var peak int64
	for _, step := range result.Attempts {
		fmt.Fprintf(&attempts, "%d:%d ", step.Density, step.PageCount)
		fmt.Fprintf(&timings, "%s ", step.Duration.Round(time.Millisecond))
		peak = max(peak, step.PeakRSSBytes)
	}
	status := "通过"
	if !verdict.Allowed {
		status = "拦截"
	}
	fmt.Printf("%-8s %-8s %-7s 页=%d 收紧=%d 超出行=%d 闸门=%s 档位:页数=%sTypst 用时=%s峰值=%.1f MiB\n",
		key, label, mode, result.PageCount, result.Density, result.OverflowLines,
		status, attempts.String(), timings.String(), float64(peak)/(1024*1024))
}

func checkMarks(document resume.Resume, preview, final resume.Result) error {
	if preview.PageCount != final.PageCount {
		return fmt.Errorf("预览和定稿的页数不同")
	}
	linkURIs := map[string]bool{}
	for index, page := range preview.Readback.Pages {
		finalPage := final.Readback.Pages[index]
		if len(finalPage.Links) != 0 || !samePosition(page.TextRuns, finalPage.TextRuns) {
			return fmt.Errorf("第 %d 页的预览和定稿文字位置不同，或定稿含预览链接", index+1)
		}
		for _, link := range page.Links {
			left, top, right, bottom := link.Rect[0], link.Rect[1], link.Rect[2], link.Rect[3]
			if left < 0 || top < 0 || left >= right || top >= bottom || right > page.Width || bottom > page.Height {
				return fmt.Errorf("链接矩形越界：%+v", link)
			}
			linkURIs[link.URI] = true
		}
	}
	var items []resume.Item
	items = append(items, document.Skills...)
	for _, group := range [][]resume.Entry{document.Education, document.Work, document.Projects, document.Awards} {
		for _, entry := range group {
			items = append(items, entry.Items...)
		}
	}
	for _, item := range items {
		if !linkURIs["cv://item/"+item.ID+"/0"] {
			return fmt.Errorf("预览缺少要点 %s 的链接", item.ID)
		}
		for _, part := range item.Parts {
			if part.ClaimID != "" && !linkURIs["cv://claim/"+part.ClaimID] {
				return fmt.Errorf("预览缺少待核实数字 %s 的链接", part.ClaimID)
			}
		}
	}
	return nil
}

func samePosition(preview, final []resume.PDFTextRun) bool {
	// PDF.js 会在链接边界切文字块，先把同一行紧挨的文字拼回去。
	coalesce := func(runs []resume.PDFTextRun) []resume.PDFTextRun {
		var joined []resume.PDFTextRun
		for _, run := range runs {
			run.Text = strings.Map(func(r rune) rune {
				if unicode.IsSpace(r) {
					return -1
				}
				return r
			}, run.Text)
			if n := len(joined); n > 0 {
				last := &joined[n-1]
				gap := run.X - (last.X + last.Width)
				if math.Abs(last.Y-run.Y) < 0.02 && gap > -0.02 && gap < 6 {
					last.Width = run.X + run.Width - last.X
					last.Text += run.Text
					continue
				}
			}
			joined = append(joined, run)
		}
		return joined
	}
	a, b := coalesce(preview), coalesce(final)
	if len(a) != len(b) {
		return false
	}
	for i, run := range a {
		other := b[i]
		if run.Text != other.Text || math.Abs(run.X-other.X) > 0.02 ||
			math.Abs(run.Y-other.Y) > 0.02 || math.Abs(run.Width-other.Width) > 0.02 {
			return false
		}
	}
	return true
}

func checkEdges(ctx context.Context, renderer *resume.Renderer, reader resume.ReadPDF, layout resume.Template, sample resume.Resume) error {
	opts := resume.Options{Template: layout.Key, TargetPages: 1}
	for density := 1; density <= 2; density++ {
		result, err := renderer.CompileAtDensity(ctx, sample, opts, density, reader)
		if err != nil {
			return err
		}
		verdict := gates.CheckPDF(sample, result, opts.TargetPages)
		printResult(layout.Key, "sample", "fixed", result, verdict)
		if !verdict.Allowed {
			return fmt.Errorf("收紧第 %d 档回读失败：%+v", density, verdict.Issues)
		}
	}

	literalText := "\\ \" # * _ @ $ < > [ ] { } " + string(rune(96)) + " #read(\"/etc/passwd\") #import\r\n下一\t行\x01"
	sample.Work = append([]resume.Entry(nil), sample.Work...)
	sample.Work[0].Items = append(sample.Work[0].Items[:len(sample.Work[0].Items):len(sample.Work[0].Items)],
		resume.Item{ID: "literal", Parts: []resume.Part{{Text: literalText}}})
	opts.Preview = true
	result, err := renderer.Render(ctx, sample, opts, reader)
	if err != nil {
		return err
	}
	if verdict := gates.CheckPDF(sample, result, 1); !verdict.Allowed {
		return fmt.Errorf("字面量回读失败：%+v", verdict.Issues)
	}
	linkLines := 0
	for _, link := range result.Readback.Pages[0].Links {
		if link.URI == "cv://item/literal/0" {
			linkLines++
		}
	}
	if linkLines < 2 {
		return fmt.Errorf("跨行链接未分开：得到 %d 块", linkLines)
	}

	sample.Work[0].Items[len(sample.Work[0].Items)-1].Parts[0].Text = "缺字测试🫠应被拦截"
	result, err = renderer.Render(ctx, sample, opts, reader)
	if err != nil {
		return err
	}
	verdict := gates.CheckPDF(sample, result, 1)
	for _, issue := range verdict.Issues {
		if issue.ItemID == "literal" && strings.Contains(issue.MissingCharacters, "🫠") {
			fmt.Printf("%-8s 字面量、跨行链接（%d 块）和缺字定位通过\n", layout.Key, linkLines)
			return nil
		}
	}
	return fmt.Errorf("缺字未定位到要点：%+v", verdict.Issues)
}

func checkMissingFont(ctx context.Context, typst string, sample resume.Resume, reader resume.ReadPDF) error {
	fonts := resume.PlatformFontPaths()
	fonts.Hiragino = filepath.Join(os.TempDir(), "cv-resume-missing-sans.ttc")
	renderer, err := resume.NewRenderer(ctx, typst, fonts)
	if err != nil {
		return err
	}
	for _, layout := range renderer.Templates() {
		want := layout.Key == "twocol" || layout.Key == "timeline"
		if layout.Available != want {
			return fmt.Errorf("%s 缺字体时的可用性错误", layout.Key)
		}
	}
	_, err = renderer.Render(ctx, sample, resume.Options{TargetPages: 1}, reader)
	if err == nil || !strings.Contains(err.Error(), "请选择其他版式") {
		return fmt.Errorf("缺字体时没有提示更换版式")
	}
	fmt.Println("缺指定黑体时现代和经典标为不可用，双栏和时序仍可用")
	return nil
}
