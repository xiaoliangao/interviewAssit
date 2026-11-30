//go:build !ios

package main

import (
	"github.com/ebitengine/purego"
	"github.com/ebitengine/purego/objc"
)

// useOverlayScrollbars：网页里的滚动条改成「滚动时才出现」的细条。macOS 接着鼠标、系统设为「自动」时
// 默认是一直显示的粗滚动条。只写进本 App 自己的偏好（不改系统设置）；WebKit 起网页进程时按这个值定滚动条样式，
// 所以要在 App 起来之前调用。
func useOverlayScrollbars() {
	if _, err := purego.Dlopen("/System/Library/Frameworks/Foundation.framework/Foundation", purego.RTLD_GLOBAL|purego.RTLD_NOW); err != nil {
		return
	}
	nsString := objc.ID(objc.GetClass("NSString"))
	str := func(s string) objc.ID { return nsString.Send(objc.RegisterName("stringWithUTF8String:"), s) }
	defaults := objc.ID(objc.GetClass("NSUserDefaults")).Send(objc.RegisterName("standardUserDefaults"))
	if defaults == 0 {
		return
	}
	defaults.Send(objc.RegisterName("setObject:forKey:"), str("WhenScrolling"), str("AppleShowScrollBars"))
}
