//go:build darwin

package main

// 截图识别（PRG-16）：用 macOS 自带的 Vision 文字识别，在本机做，图片不出这台电脑。
// App 按 MyGo 的默认不开 cgo，这里和 MyGo 一样经 purego 调 Objective-C。

import (
	"errors"
	"strings"
	"sync"
	"unsafe"

	"github.com/ebitengine/purego"
	"github.com/ebitengine/purego/objc"
)

type textRecognizer struct {
	once  sync.Once
	err   error
	image func(data uintptr, options uintptr) uintptr // CGImageSourceCreateWithData
	frame func(src uintptr, index uintptr, options uintptr) uintptr
	free  func(ref uintptr) // CFRelease
}

func (vision *textRecognizer) loadVision() error {
	vision.once.Do(func() {
		const flags = purego.RTLD_NOW | purego.RTLD_GLOBAL
		if _, err := purego.Dlopen("/System/Library/Frameworks/Vision.framework/Vision", flags); err != nil {
			vision.err = errors.New("系统文字识别不可用")
			return
		}
		imageIO, err := purego.Dlopen("/System/Library/Frameworks/ImageIO.framework/ImageIO", flags)
		if err != nil {
			vision.err = errors.New("系统图片解码不可用")
			return
		}
		cf, err := purego.Dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", flags)
		if err != nil {
			vision.err = errors.New("系统基础库不可用")
			return
		}
		purego.RegisterLibFunc(&vision.image, imageIO, "CGImageSourceCreateWithData")
		purego.RegisterLibFunc(&vision.frame, imageIO, "CGImageSourceCreateImageAtIndex")
		purego.RegisterLibFunc(&vision.free, cf, "CFRelease")
	})
	return vision.err
}

func sel(name string) objc.SEL { return objc.RegisterName(name) }

func nsString(s string) objc.ID {
	b := append([]byte(s), 0)
	return objc.ID(objc.GetClass("NSString")).Send(sel("stringWithUTF8String:"), unsafe.Pointer(&b[0]))
}

func goString(s objc.ID) string {
	if s == 0 {
		return ""
	}
	p := objc.Send[*byte](s, sel("UTF8String"))
	if p == nil {
		return ""
	}
	n := 0
	for *(*byte)(unsafe.Add(unsafe.Pointer(p), n)) != 0 {
		n++
	}
	return string(unsafe.Slice(p, n))
}

// recognizeText 识别一张 PNG / JPEG 里的中英文，按行返回。
func (vision *textRecognizer) recognizeText(image []byte) (string, error) {
	if len(image) == 0 {
		return "", errors.New("图片为空")
	}
	if err := vision.loadVision(); err != nil {
		return "", err
	}
	pool := objc.ID(objc.GetClass("NSAutoreleasePool")).Send(sel("new"))
	defer pool.Send(sel("drain"))

	data := objc.ID(objc.GetClass("NSData")).Send(sel("dataWithBytes:length:"), unsafe.Pointer(&image[0]), uintptr(len(image)))
	source := vision.image(uintptr(data), 0)
	if source == 0 {
		return "", errors.New("无法读取这张图片")
	}
	frame := vision.frame(source, 0, 0)
	vision.free(source)
	if frame == 0 {
		return "", errors.New("无法读取这张图片")
	}
	defer vision.free(frame)

	request := objc.ID(objc.GetClass("VNRecognizeTextRequest")).Send(sel("alloc")).Send(sel("init"))
	defer request.Send(sel("release"))
	request.Send(sel("setRecognitionLevel:"), 0) // VNRequestTextRecognitionLevelAccurate
	request.Send(sel("setUsesLanguageCorrection:"), true)
	languages := objc.ID(objc.GetClass("NSMutableArray")).Send(sel("array"))
	languages.Send(sel("addObject:"), nsString("zh-Hans"))
	languages.Send(sel("addObject:"), nsString("en-US"))
	request.Send(sel("setRecognitionLanguages:"), languages)

	options := objc.ID(objc.GetClass("NSDictionary")).Send(sel("dictionary"))
	handler := objc.ID(objc.GetClass("VNImageRequestHandler")).Send(sel("alloc")).Send(sel("initWithCGImage:options:"), frame, options)
	defer handler.Send(sel("release"))
	requests := objc.ID(objc.GetClass("NSArray")).Send(sel("arrayWithObject:"), request)
	var failure objc.ID
	if !objc.Send[bool](handler, sel("performRequests:error:"), requests, unsafe.Pointer(&failure)) {
		if failure != 0 {
			return "", errors.New("文字识别失败：" + goString(failure.Send(sel("localizedDescription"))))
		}
		return "", errors.New("文字识别失败")
	}

	results := request.Send(sel("results"))
	var lines []string
	for i := range objc.Send[uint](results, sel("count")) {
		candidates := results.Send(sel("objectAtIndex:"), i).Send(sel("topCandidates:"), uint(1))
		if objc.Send[uint](candidates, sel("count")) == 0 {
			continue
		}
		if line := strings.TrimSpace(goString(candidates.Send(sel("firstObject")).Send(sel("string")))); line != "" {
			lines = append(lines, line)
		}
	}
	if len(lines) == 0 {
		return "", errors.New("图片里没有识别出文字")
	}
	return strings.Join(lines, "\n"), nil
}
