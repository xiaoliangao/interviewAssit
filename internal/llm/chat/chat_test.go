package chat

import (
	"errors"
	"io"
	"strings"
	"testing"

	"cv/internal/llm"
)

func TestReadStream(t *testing.T) {
	for _, tc := range []struct {
		name string
		tail string
		err  error
	}{
		{"完成", "data: [DONE]\r\n\r\n", nil},
		{"截断", "", io.ErrUnexpectedEOF},
	} {
		t.Run(tc.name, func(t *testing.T) {
			const head = ": heartbeat\r\n\r\n" +
				"data: {\"choices\":[{\"delta\":{\"content\":\"Redis，\"}}]}\n\n" +
				"data: {\"choices\":[],\n" +
				"data: \"usage\":{\"prompt_tokens\":20,\"completion_tokens\":3,\"total_tokens\":23}}\n\n"
			var text string
			var usage llm.Usage
			err := readStream(strings.NewReader(head+tc.tail), llm.Callbacks{
				Delta: func(s string) { text += s },
				Usage: func(u llm.Usage) { usage = u },
			})
			if !errors.Is(err, tc.err) || text != "Redis，" || !usage.Reported || usage.Total != 23 {
				t.Fatalf("流式输出文字=%q 用量=%+v 错误=%v", text, usage, err)
			}
		})
	}
}
