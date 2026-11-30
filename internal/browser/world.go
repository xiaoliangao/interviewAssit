package browser

import (
	"context"
	"encoding/json"
	"errors"

	"cv/native/webkitworld"
	"github.com/egoist/mygo"
)

type World struct {
	native      webkitworld.World
	frameOrigin string
}

// AttachWorld 保留第一步探针的入口。指定来源时，Eval 可选择该来源的子文档。
func AttachWorld(win *mygo.Window, frameOrigin string) (*World, error) {
	err := ErrPageClosed
	var world *World
	mygo.RunOnMain(func() {
		if win.IsDestroyed() || win.NativeHandle() == 0 {
			return
		}
		var native webkitworld.World
		native, err = webkitworld.NewWorld()
		if err != nil {
			return
		}
		if err = native.Attach(win); err != nil {
			_ = native.Close()
			return
		}
		world = &World{native: native, frameOrigin: frameOrigin}
		win.OnClosed(func() { _ = native.Close() })
	})
	return world, err
}

func (w *World) Eval(ctx context.Context, inFrame bool, body string, data any) (json.RawMessage, error) {
	if inFrame {
		frames, err := w.frames(ctx)
		if err != nil {
			return nil, err
		}
		for _, frame := range frames {
			if frame.Ref != "" && w.frameOrigin != "" && frame.Origin == w.frameOrigin {
				return w.eval(ctx, frame.Ref, body, data, false)
			}
		}
		return nil, errors.New("指定来源的子页面尚未就绪")
	}
	return w.eval(ctx, "", body, data, false)
}

func (w *World) frames(ctx context.Context) ([]Frame, error) {
	nativeFrames, err := w.native.Frames(ctx)
	if err != nil {
		return nil, err
	}
	frames := make([]Frame, 0, len(nativeFrames))
	for _, frame := range nativeFrames {
		frames = append(frames, Frame{Ref: FrameRef(frame.Ref), Origin: frame.Origin, URL: frame.URL})
	}
	return frames, nil
}

func (w *World) eval(ctx context.Context, frame FrameRef, body string, data any, diagnostics bool) (json.RawMessage, error) {
	input, err := json.Marshal(data)
	if err != nil {
		return nil, err
	}
	result, err := w.native.Eval(ctx, string(frame), body, string(input), diagnostics)
	if err != nil {
		return nil, err
	}
	return json.RawMessage(result), nil
}
