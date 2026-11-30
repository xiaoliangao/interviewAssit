package clipboard

import (
	"errors"
	"testing"
	"time"
)

type testPasteboard struct {
	text    string
	readErr error
}

func (p *testPasteboard) writeSecret(text string) error { p.text = text; return nil }
func (p *testPasteboard) readText() ([]byte, error)     { return []byte(p.text), p.readErr }
func (p *testPasteboard) clear() error                  { p.text = ""; return nil }

func TestCopySecretExpiry(t *testing.T) {
	const secret = "138 0000 0000"
	for _, tc := range []struct {
		name, replacement, want string
		copyAgain               bool
		readErr                 error
	}{
		{name: "原值清除"},
		{name: "其他来源的值保留", replacement: "其他文字", want: "其他文字"},
		{name: "相同值再次复制以第二次计时", copyAgain: true, want: secret},
		{name: "读不到时保留", readErr: errors.New("暂不可读"), want: secret},
	} {
		t.Run(tc.name, func(t *testing.T) {
			board := &testPasteboard{readErr: tc.readErr}
			var timers []func()
			c := &Copier{
				board: board, ttl: SecretTTL, dispatch: func(fn func()) { fn() },
				after: func(d time.Duration, fn func()) {
					if d != 60*time.Second {
						t.Fatalf("清除间隔为 %s", d)
					}
					timers = append(timers, fn)
				},
			}
			if err := c.CopySecret(secret); err != nil {
				t.Fatal(err)
			}
			if tc.replacement != "" {
				board.text = tc.replacement
			}
			if tc.copyAgain {
				if err := c.CopySecret(secret); err != nil {
					t.Fatal(err)
				}
			}
			timers[0]()
			if board.text != tc.want {
				t.Fatal("首次到期后的内容不符")
			}
			if tc.copyAgain {
				timers[1]()
				if board.text != "" {
					t.Fatal("第二次复制到期后应清空")
				}
			}
		})
	}
}
