package browser

import "testing"

func TestCheckOS(t *testing.T) {
	const unsupported = "macOS 14 以下，登录状态不能保存，关掉 App 后需要重新登录"
	for _, tc := range []struct{ version, want string }{
		{"10.15.7", unsupported},
		{"13.6", unsupported},
		{"14", ""},
		{"14.0.0", ""},
		{" 27.2\n", ""},
		{"", "无法识别 macOS 版本"},
		{"14.test", "无法识别 macOS 版本"},
	} {
		t.Run(tc.version, func(t *testing.T) {
			var got string
			if err := CheckOS(tc.version); err != nil {
				got = err.Error()
			}
			if got != tc.want {
				t.Fatalf("提示为 %q，想要 %q", got, tc.want)
			}
		})
	}
}
