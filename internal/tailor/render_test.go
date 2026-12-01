package tailor

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"cv/internal/apply"
	"cv/internal/core/llmcall"
	"cv/internal/gates"
	"cv/internal/resume"
	"cv/internal/store"
)

func renderTools(t *testing.T) (*resume.Renderer, resume.ReadPDF, string) {
	t.Helper()
	if os.Getenv("CV_TAILOR_RENDER") != "1" {
		t.Skip("运行实排验收需设置 CV_TAILOR_RENDER=1")
	}
	root, err := filepath.Abs("../..")
	must(t, err)
	typst := resume.BundledTypst(root)
	renderer, err := resume.NewRenderer(t.Context(), typst, resume.MacFontPaths())
	must(t, err)
	bun, err := exec.LookPath("bun")
	must(t, err)
	return renderer, func(ctx context.Context, pdf []byte) (resume.PDFReadback, error) {
		cmd := exec.CommandContext(ctx, bun, filepath.Join(root, "pagescripts/pdfread-cli.ts"), "-")
		cmd.Dir, cmd.Stdin = root, bytes.NewReader(pdf)
		raw, err := cmd.Output()
		if err != nil {
			return resume.PDFReadback{}, err
		}
		var result resume.PDFReadback
		return result, json.Unmarshal(raw, &result)
	}, root
}

func TestProfileRendering(t *testing.T) {
	renderer, read, root := renderTools(t)
	f := newFixture(t)
	ctx := t.Context()
	deps := f.deps()
	deps.Renderer, deps.ReadPDF = renderer, read
	deps.Caller = callerFunc(func(_ context.Context, request llmcall.Request) (llmcall.Result, error) {
		reply := `{"edits":[]}`
		if request.Call.Task == "resume_rewrite" {
			reply = `{"lines":[
				{"id":"E01","text":"参与压测，耗时 900ms","claim_codes":["E01"],"op":"reword"},
				{"id":"E02","text":"协助编写回归测试","claim_codes":["E02"],"op":"keep"},
				{"id":"E03","text":"参与整理服务文档","claim_codes":["E03"],"op":"keep"},
				{"id":"E05","text":"校级竞赛获奖","claim_codes":["E05"],"op":"keep"}],
				"summary":[{"id":"summary-1","text":"参与压测","claim_codes":["E01"],"op":"reword"}],
				"skills":[{"id":"skill-1","text":"回归测试","claim_codes":["E02"],"op":"reword"}]}`
		}
		return llmcall.Result{JSON: json.RawMessage(reply)}, nil
	})
	s := New(deps)
	id, err := s.Tailor(ctx, f.jobID, f.target.ID)
	must(t, err)
	newID, err := s.Tailor(ctx, f.jobID, f.target.ID)
	must(t, err)
	versions, err := s.List(ctx, f.target.ID, f.jobID)
	must(t, err)
	if newID == id || len(versions) != 2 || versions[0].ID != newID {
		t.Fatalf("重做未保留旧版或最新版本顺序错误：%v", versions)
	}
	draftPreview, err := s.Preview(ctx, id)
	must(t, err)
	if !slices.ContainsFunc(draftPreview.Marks, func(mark MarkPosition) bool {
		return mark.LineID == "E01" && mark.Finding.Gate == apply.GateNewNumber && len(mark.Positions) > 0
	}) {
		t.Fatalf("模型重写后保留的软标记没有朱红坐标：%+v", draftPreview.Marks)
	}
	if _, err := s.Final(ctx, id); !errors.Is(err, apply.ErrNotFinal) {
		t.Fatalf("模型软标记待处理时没有拦截定稿：%v", err)
	}
	must(t, s.ReturnOriginal(ctx, id, "E01"))
	must(t, s.ReturnOriginal(ctx, newID, "E01"))
	waitPreview(t, s, id, "classic")

	row, err := s.row(ctx, id)
	must(t, err)
	input, err := s.renderInput(ctx, row)
	must(t, err)
	if input.document.Name != canaryName || input.document.Education[0].Title != canarySchool {
		t.Fatal("没有用登记库的姓名和学校排版")
	}
	for _, option := range s.Templates() {
		t.Run(option.Key, func(t *testing.T) {
			if !option.Available {
				t.Fatal("不可用的测试版式", option.Key)
			}
			for density := range 3 {
				result, err := renderer.CompileAtDensity(ctx, input.document, resume.Options{
					Template: option.Key, TargetPages: 1, Preview: true,
				}, density, read)
				must(t, err)
				if v := gates.CheckPDF(input.document, result, 1); !v.Allowed {
					t.Fatalf("收紧档 %d：%+v", density, v.Issues)
				}
				pos := linkPositions(result.Readback)
				for _, id := range []string{"E01", "summary-1", "skill-1", "contact-phone", "contact-email"} {
					if len(pos.lines[id]) == 0 {
						t.Fatalf("缺少 %s 的预览坐标", id)
					}
				}
			}
		})
	}

	preview, err := s.Preview(ctx, id)
	must(t, err)
	if len(preview.PDF) == 0 || preview.Template != "classic" || len(preview.Changes) < 2 {
		t.Fatalf("初次预览错误：%s", preview.RenderError)
	}
	must(t, s.SetFormat(ctx, id, "twocol", 2))
	must(t, s.SetFormat(ctx, id, "modern", 1))
	pending, err := s.Preview(ctx, id)
	must(t, err)
	if !pending.Rendering || !bytes.Equal(pending.PDF, preview.PDF) || pending.Template != "classic" {
		t.Fatal("换版式时没有继续显示上一份 PDF")
	}
	waitPreview(t, s, id, "modern")
	must(t, s.SetFormat(ctx, id, "classic", 1))
	waitPreview(t, s, id, "classic")
	final, err := s.Final(ctx, id)
	must(t, err)
	readback, err := read(ctx, final.PDF)
	must(t, err)
	if final.Pages != 1 || final.TemplateVersion != "classic@1" || len(final.TypstSource) == 0 ||
		!strings.HasPrefix(final.EngineVersion, "typst-0.15.1") || len(readback.Pages[0].Links) != 0 {
		t.Fatal("定稿信息或链接状态不正确")
	}

	control, err := s.FirstPage(ctx, id, false)
	must(t, err)
	masked, err := s.FirstPage(ctx, id, true)
	must(t, err)
	row, err = s.row(ctx, id)
	must(t, err)
	input, err = s.renderInput(ctx, row)
	must(t, err)
	linked, err := renderer.Render(ctx, input.document, resume.Options{Template: "classic", TargetPages: 1, Preview: true}, read)
	must(t, err)
	linkedImage, err := renderer.FirstPagePNG(ctx, linked)
	must(t, err)
	checkSamePixels(t, control, linkedImage)
	verifyMaskPixels(t, control, masked, linked.Readback)
	t.Run("OCR", func(t *testing.T) {
		verifyVision(t, root, control, masked)
	})

	must(t, s.EditLine(ctx, id, "E02", "协助编写 17 条回归测试"))
	if _, err := s.Final(ctx, id); !errors.Is(err, apply.ErrNotFinal) {
		t.Fatalf("未处理标记时没有拦截定稿：%v", err)
	}
	marked := waitPreview(t, s, id, "classic")
	if len(marked.Marks) == 0 || len(marked.Marks[0].Positions) == 0 {
		t.Fatal("未核实数字没有朱红标记坐标")
	}
	must(t, s.ReturnOriginal(ctx, id, "E02"))
	waitPreview(t, s, id, "classic")

	put(t, f.db, `INSERT INTO applications (id,job_id,target_id,resume_version_id,channel,status,created_at,updated_at)
	 VALUES (1,?,?,?,'manual','applied',0,0)`, f.jobID, f.target.ID, id)
	snapshot, err := f.db.SaveSnapshot(ctx, store.SnapshotInput{
		ApplicationID: 1, Kind: "resume", Body: final.PDF, TypstSource: final.TypstSource,
		TemplateVersion: final.TemplateVersion, EngineVersion: final.EngineVersion,
	})
	must(t, err)
	must(t, s.Freeze(ctx, id))
	must(t, s.SetFormat(ctx, f.target.MasterID, "timeline", 2))
	waitPreview(t, s, f.target.MasterID, "timeline")
	must(t, f.registry.Put(ctx, "profile.name", "姓名", "fixture"))
	other, err := s.Final(ctx, newID)
	must(t, err)
	if bytes.Equal(other.PDF, final.PDF) {
		t.Fatal("更新登记后新稿仍与旧稿相同")
	}
	frozenPDF, err := os.ReadFile(filepath.Join(f.db.Layout.Root, snapshot.Path))
	must(t, err)
	frozenSource, err := os.ReadFile(filepath.Join(f.db.Layout.Root, snapshot.SourcePath.String))
	must(t, err)
	if !bytes.Equal(frozenPDF, final.PDF) || !bytes.Equal(frozenSource, final.TypstSource) {
		t.Fatal("冻结的投递文件变化")
	}
}

func waitPreview(t *testing.T, s *Service, id int64, template string) PreviewResult {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		state, err := s.Preview(t.Context(), id)
		must(t, err)
		if state.RenderError != "" {
			t.Fatal(state.RenderError)
		}
		if !state.Rendering && state.Template == template {
			return state
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("预览未在 5 秒内更新")
	return PreviewResult{}
}

func checkSamePixels(t *testing.T, final, preview []byte) {
	t.Helper()
	before, err := png.Decode(bytes.NewReader(final))
	must(t, err)
	after, err := png.Decode(bytes.NewReader(preview))
	must(t, err)
	if before.Bounds() != after.Bounds() {
		t.Fatal("同档预览与定稿的首页尺寸不一致")
	}
	var differences int
	var first image.Point
	for y := range before.Bounds().Dy() {
		for x := range before.Bounds().Dx() {
			r1, g1, b1, a1 := before.At(x, y).RGBA()
			r2, g2, b2, a2 := after.At(x, y).RGBA()
			if r1 != r2 || g1 != g2 || b1 != b2 || a1 != a2 {
				if differences == 0 {
					first = image.Pt(x, y)
				}
				differences++
			}
		}
	}
	// 链接切分字体运行段可让 Typst PNG 有亚像素的抗锯齿差异。
	if differences > before.Bounds().Dx()*before.Bounds().Dy()/10000 {
		t.Fatalf("同档预览和定稿首页相差 %d 个像素，第一处在 %v", differences, first)
	}
	t.Logf("同档预览与定稿首页的像素差异：%d", differences)
}

func verifyMaskPixels(t *testing.T, control, masked []byte, readback resume.PDFReadback) {
	t.Helper()
	before, err := png.Decode(bytes.NewReader(control))
	must(t, err)
	after, err := png.Decode(bytes.NewReader(masked))
	must(t, err)
	page := readback.Pages[0]
	if before.Bounds() != after.Bounds() || math.Abs(float64(after.Bounds().Dx())/page.Width-2) > .005 {
		t.Fatal("首页图片尺寸不符合 PDF 双倍比例")
	}
	sx, sy := float64(after.Bounds().Dx())/page.Width, float64(after.Bounds().Dy())/page.Height
	var boxes []image.Rectangle
	for _, field := range []string{"contact-phone", "contact-email"} {
		for _, rect := range mergeRects(linkPositions(readback).lines[field]) {
			b := rect.Bounds
			boxes = append(boxes, image.Rect(int(math.Floor(b[0]*sx)), int(math.Floor(b[1]*sy)), int(math.Ceil(b[2]*sx)), int(math.Ceil(b[3]*sy))))
		}
	}
	if len(boxes) != 2 {
		t.Fatal("预览首页应有两个独立的联系字段矩形")
	}
	var changed int
	for y := range before.Bounds().Dy() {
		for x := range before.Bounds().Dx() {
			r1, g1, b1, a1 := before.At(x, y).RGBA()
			r2, g2, b2, a2 := after.At(x, y).RGBA()
			if r1 == r2 && g1 == g2 && b1 == b2 && a1 == a2 {
				continue
			}
			changed++
			if !slices.ContainsFunc(boxes, func(box image.Rectangle) bool { return image.Pt(x, y).In(box) }) {
				t.Fatalf("打码覆盖了联系方式矩形以外的像素：%d,%d", x, y)
			}
		}
	}
	if changed <= 0 {
		t.Fatal("打码没有改变任何像素")
	}
}

func verifyVision(t *testing.T, root string, control, masked []byte) {
	t.Helper()
	helper := os.Getenv("CV_TAILOR_OCR")
	if helper == "" {
		helper = filepath.Join(root, ".res/bin/cv-vision-ocr")
	}
	dir := t.TempDir()
	recognize := func(name string, image []byte) string {
		path := filepath.Join(dir, name+".png")
		must(t, os.WriteFile(path, image, 0600))
		if filepath.Base(helper) == "tesseract" {
			out, err := exec.CommandContext(t.Context(), helper, path, "stdout", "--psm", "11").Output()
			if err != nil {
				t.Fatalf("Tesseract OCR：%v", err)
			}
			return strings.Join(strings.Fields(string(out)), "")
		}
		out, err := exec.CommandContext(t.Context(), helper, path).Output()
		if err != nil {
			var failure *exec.ExitError
			if errors.As(err, &failure) {
				t.Fatalf("Vision OCR：%v：%s", err, strings.TrimSpace(string(failure.Stderr)))
			}
			t.Fatalf("Vision OCR：%v", err)
		}
		var result struct {
			Lines []string `json:"lines"`
		}
		must(t, json.Unmarshal(out, &result))
		return strings.ReplaceAll(strings.Join(result.Lines, ""), " ", "")
	}
	original := recognize("control", control)
	censored := recognize("masked", masked)
	for _, canary := range []string{"19900000001", canaryEmail} {
		if !strings.Contains(original, canary) || strings.Contains(censored, canary) {
			t.Fatalf("OCR 正对照或打码结果不符合预期，字段类型采用金丝雀值")
		}
	}
	unmasked := []string{"CacheProject"}
	if filepath.Base(helper) != "tesseract" {
		unmasked = append(unmasked, canaryName)
	}
	for _, text := range unmasked {
		if !strings.Contains(original, text) || !strings.Contains(censored, text) {
			t.Fatal("打码后 OCR 未能稳定识别其他字段")
		}
	}
}

func TestProfileReadbackFailures(t *testing.T) {
	renderer, read, root := renderTools(t)
	f := newFixture(t)
	ctx := t.Context()
	deps := f.deps()
	deps.Renderer, deps.ReadPDF = renderer, read
	s := New(deps)
	masterID := f.target.MasterID

	fonts := resume.MacFontPaths()
	fonts.Hiragino = filepath.Join(t.TempDir(), "missing.ttc")
	missingRenderer, err := resume.NewRenderer(ctx, resume.BundledTypst(root), fonts)
	must(t, err)
	missingDeps := deps
	missingDeps.Renderer = missingRenderer
	for _, option := range New(missingDeps).Templates() {
		if option.Available != (option.Key == "twocol" || option.Key == "timeline") {
			t.Fatalf("字体缺失时版式可用性错误：%+v", option)
		}
	}

	literal := "处理 #read(\"/etc/passwd\") #import; `反引号` * _ @ $ \\ # \"双引号\"\r\n换行后原样回读"
	put(t, f.db, "UPDATE claims SET text = ? WHERE id = 3", literal)
	if _, err := s.Final(ctx, masterID); err != nil {
		t.Fatalf("数据库资料经 Typst 字面量输出失败：%v", err)
	}
	put(t, f.db, "UPDATE claims SET text = ? WHERE id = 3", literal+" 🫠")
	_, err = s.Final(ctx, masterID)
	var blocked *FinalError
	if !errors.As(err, &blocked) || !slices.ContainsFunc(blocked.Issues, func(issue gates.PDFIssue) bool {
		return issue.ItemID == "E03" && strings.Contains(issue.MissingCharacters, "🫠")
	}) {
		t.Fatalf("缺字时应列出字和要点编号：%v", err)
	}
	put(t, f.db, "UPDATE claims SET text = ? WHERE id = 3", literal)

	put(t, f.db, "DELETE FROM registry_fields WHERE key = 'profile.email'")
	_, err = s.Final(ctx, masterID)
	if !errors.Is(err, apply.ErrNotFinal) || !strings.Contains(err.Error(), "缺少邮箱") {
		t.Fatalf("缺少联系方式时没有字段名：%v", err)
	}
	must(t, f.registry.Put(ctx, "profile.email", canaryEmail, "fixture"))

	for i := int64(20); i < 42; i++ {
		text := strings.Repeat("核对服务异常，归纳回归测试的边界情况并记录结果。", 4)
		put(t, f.db, `INSERT INTO claims (id, experience_id, code, text, involvement, status, created_at, updated_at)
		 VALUES (?,1,?,?,'member','confirmed',0,0)`, i, fmt.Sprintf("E%02d", i), text)
	}
	row, err := s.row(ctx, masterID)
	must(t, err)
	_, rendered, err := s.final(ctx, row)
	if !errors.As(err, &blocked) || blocked.OverflowLines <= 0 || !strings.Contains(err.Error(), "还多") {
		t.Fatalf("超页未报告还多几行：%v", err)
	}
	if len(rendered.Attempts) != 3 || rendered.Attempts[1].Density != 1 || rendered.Attempts[2].Density != 2 {
		t.Fatalf("没有按顺序尝试两档收紧：%+v", rendered.Attempts)
	}
	t.Logf("资料长样例：页数 %d，收紧两档后还多 %d 行", rendered.PageCount, blocked.OverflowLines)
}
