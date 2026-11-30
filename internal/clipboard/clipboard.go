package clipboard

import (
	"crypto/sha256"
	"errors"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
)

const SecretTTL = 60 * time.Second

type pasteboard interface {
	writeSecret(string) error
	readText() ([]byte, error)
	clear() error
}

type Copier struct {
	board    pasteboard
	after    func(time.Duration, func())
	dispatch func(func())
	ttl      time.Duration
	mu       sync.Mutex
	version  uint64
}

var system = NewSystem(SecretTTL)

func CopySecret(text string) error { return system.CopySecret(text) }

// NewSystem 允许在真实剪贴板探针中缩短验证时间。
func NewSystem(ttl time.Duration) *Copier {
	return &Copier{
		board: systemPasteboard{}, ttl: ttl, dispatch: mygo.RunOnMain,
		after: func(d time.Duration, fn func()) { time.AfterFunc(d, fn) },
	}
}

func (c *Copier) CopySecret(text string) error {
	if text == "" {
		return errors.New("没有可复制的内容")
	}
	result := errors.New("剪贴板不可用")
	c.dispatch(func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		result = c.board.writeSecret(text)
		if result != nil {
			return
		}
		c.version++
		version := c.version
		fingerprint := sha256.Sum256([]byte(text))
		c.after(c.ttl, func() { c.expire(version, fingerprint) })
	})
	return result
}

func (c *Copier) expire(version uint64, fingerprint [sha256.Size]byte) {
	c.dispatch(func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		if version != c.version {
			return
		}
		current, err := c.board.readText()
		if err == nil && sha256.Sum256(current) == fingerprint {
			_ = c.board.clear()
		}
	})
}

type systemPasteboard struct{}

func (systemPasteboard) writeSecret(text string) error {
	return mygo.Clipboard.Write(transfer.TextData(text), mygo.ClipboardOptions{Concealed: true})
}

func (systemPasteboard) readText() ([]byte, error) { return mygo.Clipboard.ReadFormat(transfer.Text) }
func (systemPasteboard) clear() error              { return mygo.Clipboard.Write(transfer.Data{}) }
