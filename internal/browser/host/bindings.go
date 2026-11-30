package host

import (
	"context"

	"cv/internal/browser"
)

type browserMethods interface {
	Show() error
	Sites() []Site
	Open(siteID string) error
	OpenURL(session browser.SessionKind, address string) error
	Navigate(input string) error
	Back()
	Forward()
	Reload()
	Stop()
	RemoveSite(id string) error
	SetSlot(rect Rect) error
	State() State
	SearchEngine() string
	SetSearchEngine(engine string) error
	ClearSession(kind browser.SessionKind) error
	CopyFields(ctx context.Context) ([]CopyField, error)
	Copy(ctx context.Context, key string) error
	CopyFiles(ctx context.Context) ([]CopyFile, error)
	SetFileDragSlots(ctx context.Context, slots []FileDragSlot) error
	UploadToActive(ctx context.Context, attachmentID int64) error
}

type Bindings struct{ browserMethods }

// Bindings 只发布可以经 JSON 调用的接口，Go 回调和隔离脚本入口留在宿主内。
func (h *Host) Bindings() Bindings { return Bindings{h} }
