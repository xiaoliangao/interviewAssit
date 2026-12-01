package resume

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const compileTimeout = 30 * time.Second

// 排队覆盖所有实例，避免同时启动两个排版进程。
var compileSlot = make(chan struct{}, 1)

type layout struct {
	key         string
	name        string
	version     string
	needsSans   bool
	needsMono   bool
	needsItalic bool
}

var layouts = []layout{
	{key: "twocol", name: "双栏", version: "twocol@1"},
	{key: "modern", name: "现代", version: "modern@1", needsSans: true, needsItalic: true},
	{key: "classic", name: "经典", version: "classic@1", needsSans: true},
	{key: "timeline", name: "时序", version: "timeline@1", needsMono: true},
}

type FontPaths struct {
	Songti      string
	Hiragino    string
	YaHei       string
	Times       string
	TimesBold   string
	TimesItalic string
	Menlo       string
	windows     bool
}

func MacFontPaths() FontPaths {
	const fonts = "/System/Library/Fonts"
	const supplemental = fonts + "/Supplemental"
	return FontPaths{
		Songti:      supplemental + "/Songti.ttc",
		Hiragino:    fonts + "/Hiragino Sans GB.ttc",
		Times:       supplemental + "/Times New Roman.ttf",
		TimesBold:   supplemental + "/Times New Roman Bold.ttf",
		TimesItalic: supplemental + "/Times New Roman Italic.ttf",
		Menlo:       fonts + "/Menlo.ttc",
	}
}

func PlatformFontPaths() FontPaths {
	return platformFontPaths(runtime.GOOS, os.Getenv("WINDIR"))
}

func platformFontPaths(goos, windowsDir string) FontPaths {
	if goos != "windows" {
		return MacFontPaths()
	}
	if windowsDir == "" {
		windowsDir = `C:\Windows`
	}
	dir := filepath.Join(windowsDir, "Fonts")
	return FontPaths{
		Songti:      filepath.Join(dir, "simsun.ttc"),
		Hiragino:    filepath.Join(dir, "simhei.ttf"),
		YaHei:       filepath.Join(dir, "msyh.ttc"),
		Times:       filepath.Join(dir, "times.ttf"),
		TimesBold:   filepath.Join(dir, "timesbd.ttf"),
		TimesItalic: filepath.Join(dir, "timesi.ttf"),
		Menlo:       filepath.Join(dir, "consola.ttf"),
		windows:     true,
	}
}

type Template struct {
	Key          string   `json:"key"`
	Name         string   `json:"name"`
	Version      string   `json:"version"`
	Available    bool     `json:"available"`
	MissingFonts []string `json:"missingFonts"`
}

type Renderer struct {
	binary  string
	version string
	fonts   FontPaths
}

// BundledTypst 返回开发阶段随仓库放置的官方构建。打包时应传入 App 的资源路径。
func BundledTypst(projectRoot string) string {
	return filepath.Join(projectRoot, "third_party", "typst", "0.15.1-"+runtime.GOOS+"-"+runtime.GOARCH, typstExecutable(runtime.GOOS))
}

// ResourceTypst 取 MyGo 安装资源里的排版程序。
func ResourceTypst(resources string) string {
	return filepath.Join(resources, "bin", typstExecutable(runtime.GOOS))
}

func typstExecutable(goos string) string {
	if goos == "windows" {
		return "typst.exe"
	}
	return "typst"
}

func NewRenderer(ctx context.Context, typstPath string, fonts FontPaths) (*Renderer, error) {
	if !filepath.IsAbs(typstPath) {
		var err error
		typstPath, err = filepath.Abs(typstPath)
		if err != nil {
			return nil, err
		}
	}
	probe, cancel := context.WithTimeout(ctx, compileTimeout)
	defer cancel()
	cmd := exec.CommandContext(probe, typstPath, "--version")
	hideTypstConsole(cmd)
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("检查随附的 Typst：%w", err)
	}
	version := strings.TrimSpace(string(out))
	if !strings.HasPrefix(version, "typst ") {
		return nil, errors.New("随附程序未返回 Typst 版本")
	}
	return &Renderer{binary: typstPath, version: version, fonts: fonts}, nil
}

func (renderer *Renderer) fontFiles(layout layout) []string {
	fonts := renderer.fonts
	files := []string{fonts.Songti, fonts.Times, fonts.TimesBold}
	if layout.needsSans {
		files = append(files, fonts.Hiragino)
		if fonts.windows {
			files = append(files, fonts.YaHei)
		}
	}
	if layout.needsItalic {
		files = append(files, fonts.TimesItalic)
	}
	if layout.needsMono {
		files = append(files, fonts.Menlo)
	}
	return files
}

func missingFonts(files []string) []string {
	missing := make([]string, 0)
	for _, file := range files {
		if info, err := os.Stat(file); err != nil || !info.Mode().IsRegular() {
			missing = append(missing, file)
		}
	}
	return missing
}

func (renderer *Renderer) Templates() []Template {
	result := make([]Template, 0, len(layouts))
	for _, layout := range layouts {
		missing := missingFonts(renderer.fontFiles(layout))
		result = append(result, Template{
			Key: layout.key, Name: layout.name, Version: layout.version,
			Available: len(missing) == 0, MissingFonts: missing,
		})
	}
	return result
}

type Options struct {
	Template    string
	TargetPages int
	Preview     bool
}

type Attempt struct {
	Density      int
	PageCount    int
	Duration     time.Duration
	PeakRSSBytes int64
}

type Result struct {
	PDF             []byte
	Source          []byte
	TemplateVersion string
	TypstVersion    string
	Density         int
	PageCount       int
	OverflowLines   int
	Readback        PDFReadback
	Diagnostics     string
	Attempts        []Attempt
}

type ReadPDF func(context.Context, []byte) (PDFReadback, error)

func (renderer *Renderer) Render(ctx context.Context, document Resume, options Options, read ReadPDF) (Result, error) {
	return renderer.render(ctx, document, options, read, 0, 2)
}

// CompileAtDensity 用于逐档验收。应用正常排版使用 Render。
func (renderer *Renderer) CompileAtDensity(ctx context.Context, document Resume, options Options, density int, read ReadPDF) (Result, error) {
	return renderer.render(ctx, document, options, read, density, density)
}

func (renderer *Renderer) render(ctx context.Context, document Resume, options Options, read ReadPDF, first, last int) (Result, error) {
	if options.TargetPages < 1 || first < 0 || last > 2 || read == nil {
		return Result{}, errors.New("排版参数无效")
	}
	if options.Template == "" {
		options.Template = DefaultTemplate
	}
	var selected layout
	for _, candidate := range layouts {
		if candidate.key == options.Template {
			selected = candidate
			break
		}
	}
	if selected.key == "" {
		return Result{}, fmt.Errorf("找不到版式 %q", options.Template)
	}
	files := renderer.fontFiles(selected)
	if missing := missingFonts(files); len(missing) > 0 {
		return Result{}, fmt.Errorf("版式 %s 缺少字体，请选择其他版式：%s", selected.name, strings.Join(missing, "、"))
	}

	data, _ := prepare(document)
	result := Result{TemplateVersion: selected.version, TypstVersion: renderer.version}
	for density := first; density <= last; density++ {
		source, err := sourceFor(data, selected, density, options.Preview, renderer.fonts.windows)
		if err != nil {
			return Result{}, err
		}
		pdf, metrics, diagnostics, err := renderer.compile(ctx, files, source)
		if err != nil {
			return Result{}, err
		}
		readback, err := read(ctx, pdf)
		if err != nil {
			return Result{}, fmt.Errorf("回读排版结果：%w", err)
		}
		if len(readback.Pages) == 0 {
			return Result{}, errors.New("回读没有返回 PDF 页面")
		}

		result.PDF, result.Source = pdf, source
		result.Readback, result.Diagnostics = readback, diagnostics
		result.Density, result.PageCount = density, len(readback.Pages)
		metrics.Density, metrics.PageCount = density, result.PageCount
		result.Attempts = append(result.Attempts, metrics)
		if !nextDensity(density, last, result.PageCount, options.TargetPages) {
			break
		}
	}
	if result.PageCount > options.TargetPages {
		for _, page := range result.Readback.Pages[options.TargetPages:] {
			result.OverflowLines += len(page.Baselines)
		}
	}
	return result, nil
}

func nextDensity(density, last, pages, target int) bool {
	return density < last && pages > target
}

func (renderer *Renderer) FirstPagePNG(ctx context.Context, result Result) ([]byte, error) {
	for _, candidate := range layouts {
		if candidate.version == result.TemplateVersion {
			png, _, _, err := renderer.compileOutput(ctx, renderer.fontFiles(candidate), result.Source, "resume.png",
				"--format", "png", "--pages", "1", "--ppi", "144")
			return png, err
		}
	}
	return nil, errors.New("找不到首页图的版式")
}

func (renderer *Renderer) compile(ctx context.Context, fonts []string, source []byte) ([]byte, Attempt, string, error) {
	return renderer.compileOutput(ctx, fonts, source, "resume.pdf")
}

func (renderer *Renderer) compileOutput(ctx context.Context, fonts []string, source []byte, output string, flags ...string) ([]byte, Attempt, string, error) {
	select {
	case compileSlot <- struct{}{}:
		defer func() { <-compileSlot }()
	case <-ctx.Done():
		return nil, Attempt{}, "", ctx.Err()
	}

	dir, err := os.MkdirTemp("", "cv-resume-")
	if err != nil {
		return nil, Attempt{}, "", err
	}
	defer os.RemoveAll(dir)
	fontDir := filepath.Join(dir, "fonts")
	if err := os.Mkdir(fontDir, 0700); err != nil {
		return nil, Attempt{}, "", err
	}
	for _, font := range fonts {
		path, err := filepath.Abs(font)
		if err != nil {
			return nil, Attempt{}, "", err
		}
		if err := stageFont(path, filepath.Join(fontDir, filepath.Base(font))); err != nil {
			return nil, Attempt{}, "", fmt.Errorf("准备排版字体：%w", err)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "resume.typ"), source, 0600); err != nil {
		return nil, Attempt{}, "", err
	}

	deadline, cancel := context.WithTimeout(ctx, compileTimeout)
	defer cancel()
	args := []string{"compile",
		"--ignore-system-fonts", "--ignore-embedded-fonts", "--font-path", fontDir,
		"--root", dir, "--package-path", filepath.Join(dir, "packages"),
		"--package-cache-path", filepath.Join(dir, "cache"), "--creation-timestamp", "0",
		"--diagnostic-format", "short"}
	args = append(args, flags...)
	args = append(args, "resume.typ", output)
	cmd := exec.CommandContext(deadline, renderer.binary, args...)
	hideTypstConsole(cmd)
	cmd.Dir = dir
	cmd.WaitDelay = time.Second
	var diagnostics bytes.Buffer
	cmd.Stderr = &diagnostics
	start := time.Now()
	if err := cmd.Run(); err != nil {
		if deadline.Err() != nil {
			return nil, Attempt{}, "", fmt.Errorf("简历排版中止：%w", deadline.Err())
		}
		return nil, Attempt{}, "", fmt.Errorf("简历排版失败（%w）：%s", err, strings.TrimSpace(diagnostics.String()))
	}
	metrics := Attempt{Duration: time.Since(start), PeakRSSBytes: peakRSS(cmd.ProcessState)}
	data, err := os.ReadFile(filepath.Join(dir, output))
	return data, metrics, diagnostics.String(), err
}

func stageFont(source, target string) error {
	if runtime.GOOS != "windows" {
		return os.Symlink(source, target)
	}
	// Windows 普通用户不能默认创建符号链接，跨磁盘时也不能用硬链接。
	if err := os.Link(source, target); err == nil {
		return nil
	}
	in, err := os.Open(source)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	return errors.Join(err, out.Close())
}
