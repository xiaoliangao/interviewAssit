package webkitworld

import (
	"context"
	"io"

	"github.com/egoist/mygo"
)

type Frame struct {
	Ref    string
	Origin string
	URL    string
}

//mygo:native
//mygo:mainthread
type World interface {
	io.Closer
	Attach(win *mygo.Window) error
	CaptureViews(win *mygo.Window) error
	AttachNewView(win *mygo.Window, onActivity func()) error
	ConsumePopupGesture() bool
	Frames(ctx context.Context) ([]Frame, error)
	Eval(ctx context.Context, ref string, body string, data string, diagnostics bool) (string, error)
}
