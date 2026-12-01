package main

// 第 1 步的验证台：把简历排版和实时语音接到页面上（前端在 web/）。
// 正式的简历页和模拟面试页做出来以后，这里的绑定会换成正式的服务。

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"github.com/egoist/mygo"

	"cv/internal/browser"
	"cv/internal/gates"
	"cv/internal/resume"
	"cv/internal/voice"
)

// ResumeLab 排样例简历，给页面预览和回读结果。
type ResumeLab struct {
	renderer *resume.Renderer
	hidden   browser.HiddenPages
	initErr  error
	mu       sync.Mutex // 页面连续改参数时，一次只排一份
}

// RenderRequest 是页面发来的一次排版请求。
type RenderRequest struct {
	Template    string        `json:"template"`
	TargetPages int           `json:"targetPages"`
	Preview     bool          `json:"preview"`
	Document    resume.Resume `json:"document"`
}

// RenderAttempt 是一档收紧的结果。
type RenderAttempt struct {
	Density   int     `json:"density"`
	PageCount int     `json:"pageCount"`
	Ms        int64   `json:"ms"`
	PeakMiB   float64 `json:"peakMiB"`
}

// RenderResponse 是排好的 PDF 和闸门结论。
type RenderResponse struct {
	PDF             string             `json:"pdf"` // base64
	TemplateVersion string             `json:"templateVersion"`
	TypstVersion    string             `json:"typstVersion"`
	Density         int                `json:"density"`
	PageCount       int                `json:"pageCount"`
	OverflowLines   int                `json:"overflowLines"`
	Readback        resume.PDFReadback `json:"readback"`
	Verdict         gates.PDFVerdict   `json:"verdict"`
	Attempts        []RenderAttempt    `json:"attempts"`
	ElapsedMs       int64              `json:"elapsedMs"`
}

func newResumeLab(resources string) *ResumeLab {
	lab := &ResumeLab{}
	hidden, err := browser.NewHiddenPages("cv-pdf", os.DirFS(filepath.Join(resources, "hidden")))
	if err != nil {
		lab.initErr = err
		return lab
	}
	lab.hidden = hidden
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	lab.renderer, lab.initErr = resume.NewRenderer(ctx, resume.ResourceTypst(resources), resume.PlatformFontPaths())
	return lab
}

// Templates 列出内置模板，缺字体的标成不可用。
func (lab *ResumeLab) Templates() ([]resume.Template, error) {
	if lab.initErr != nil {
		return nil, lab.initErr
	}
	return lab.renderer.Templates(), nil
}

// Render 排一份简历，回读后过 PDF 闸门。
func (lab *ResumeLab) Render(request RenderRequest) (RenderResponse, error) {
	if lab.initErr != nil {
		return RenderResponse{}, lab.initErr
	}
	lab.mu.Lock()
	defer lab.mu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	started := time.Now()
	var result resume.Result
	// 整次排版共用一个隐藏页面：收紧时要回读好几次，不必每次新开窗口。
	err := lab.hidden.WithPage(ctx, "index.html", func(win *mygo.Window) error {
		read := func(ctx context.Context, pdf []byte) (resume.PDFReadback, error) {
			script := "return window.readResumePDF(" + strconv.Quote(base64.StdEncoding.EncodeToString(pdf)) + ")"
			value, err := win.Page().EvalContext(ctx, script)
			if err != nil {
				return resume.PDFReadback{}, err
			}
			raw, err := json.Marshal(value)
			if err != nil {
				return resume.PDFReadback{}, err
			}
			var readback resume.PDFReadback
			err = json.Unmarshal(raw, &readback)
			return readback, err
		}
		var err error
		result, err = lab.renderer.Render(ctx, request.Document, resume.Options{
			Template: request.Template, TargetPages: request.TargetPages, Preview: request.Preview,
		}, read)
		return err
	})
	if err != nil {
		return RenderResponse{}, err
	}

	response := RenderResponse{
		PDF:             base64.StdEncoding.EncodeToString(result.PDF),
		TemplateVersion: result.TemplateVersion,
		TypstVersion:    result.TypstVersion,
		Density:         result.Density,
		PageCount:       result.PageCount,
		OverflowLines:   result.OverflowLines,
		Readback:        result.Readback,
		Verdict:         gates.CheckPDF(request.Document, result, request.TargetPages),
		ElapsedMs:       time.Since(started).Milliseconds(),
	}
	for _, attempt := range result.Attempts {
		response.Attempts = append(response.Attempts, RenderAttempt{
			Density: attempt.Density, PageCount: attempt.PageCount,
			Ms: attempt.Duration.Milliseconds(), PeakMiB: float64(attempt.PeakRSSBytes) / (1 << 20),
		})
	}
	return response, nil
}

// 语音的事件：页面按这些名字订阅（events.voiceReady 等）。
var (
	voiceReady      = mygo.NewEvent[voice.SessionEvent]("voice:ready")
	voiceTranscript = mygo.NewEvent[voice.TranscriptEvent]("voice:transcript")
	voiceAudio      = mygo.NewEvent[voice.AudioEvent]("voice:audio")
	voiceStop       = mygo.NewEvent[voice.StopEvent]("voice:stop")
	voiceTiming     = mygo.NewEvent[voice.Timing]("voice:timing")
	voiceError      = mygo.NewEvent[voice.ErrorEvent]("voice:error")
	voiceUsage      = mygo.NewEvent[voice.UsageEvent]("voice:usage")
	voiceEnded      = mygo.NewEvent[voice.EndEvent]("voice:ended")
	voiceExamine    = mygo.NewEvent[voice.ExamineEvent]("voice:examine")
)

// mainWindow 是语音事件发往的窗口；语音会话都由主窗口里的页面发起。
var mainWindow struct {
	sync.Mutex
	win *mygo.Window
}

func setMainWindow(win *mygo.Window) {
	mainWindow.Lock()
	mainWindow.win = win
	mainWindow.Unlock()
}

func publishVoice(name string, payload any) {
	mainWindow.Lock()
	win := mainWindow.win
	mainWindow.Unlock()
	if win == nil {
		return
	}
	var err error
	switch name {
	case "voice:ready":
		err = emitAs(voiceReady, win, payload)
	case "voice:transcript":
		err = emitAs(voiceTranscript, win, payload)
	case "voice:audio":
		err = emitAs(voiceAudio, win, payload)
	case "voice:stop":
		err = emitAs(voiceStop, win, payload)
	case "voice:timing":
		err = emitAs(voiceTiming, win, payload)
	case "voice:error":
		err = emitAs(voiceError, win, payload)
	case "voice:usage":
		err = emitAs(voiceUsage, win, payload)
	case "voice:ended":
		err = emitAs(voiceEnded, win, payload)
	case "voice:examine":
		err = emitAs(voiceExamine, win, payload)
	default:
		err = errors.New("未知的语音事件：" + name)
	}
	if err != nil {
		logf("语音事件 %s 没发出去：%v", name, err)
	}
}

// emitAs 把服务给的值按事件的类型发出；类型对不上说明两边约定变了。
func emitAs[T any](event *mygo.Event[T], win *mygo.Window, payload any) error {
	switch value := payload.(type) {
	case T:
		return event.Emit(win, value)
	case *T:
		return event.Emit(win, *value)
	default:
		return errors.New("事件内容的类型不对")
	}
}
