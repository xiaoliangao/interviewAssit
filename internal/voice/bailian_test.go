package voice

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func TestBailianCommands(t *testing.T) {
	data, err := json.Marshal(command("run-task", "task", asrPayload("为什么用 Redis？", []string{strings.Repeat("试", 400), "Kafka", "p99"}, 450)))
	if err != nil {
		t.Fatal(err)
	}
	var request struct {
		Header struct {
			Action    string `json:"action"`
			TaskID    string `json:"task_id"`
			Streaming string `json:"streaming"`
		} `json:"header"`
		Payload struct {
			Model      string         `json:"model"`
			Parameters map[string]any `json:"parameters"`
			Input      struct {
				Context []struct {
					Role    string `json:"role"`
					Content []struct {
						Type string `json:"type"`
						Text string `json:"text"`
					} `json:"content"`
				} `json:"context"`
			} `json:"input"`
		} `json:"payload"`
	}
	if err := json.Unmarshal(data, &request); err != nil {
		t.Fatal(err)
	}
	if request.Header.Action != "run-task" || request.Header.TaskID != "task" || request.Header.Streaming != "duplex" ||
		request.Payload.Model != "fun-asr-realtime" || request.Payload.Parameters["max_sentence_silence"] != float64(450) {
		t.Fatalf("转写指令格式错误 %s", data)
	}
	context := request.Payload.Input.Context
	if len(context) != 2 || context[0].Role != "user" || context[0].Content[0].Type != "input_text" ||
		utf8.RuneCountInString(context[0].Content[0].Text) != 400 || !strings.Contains(context[1].Content[0].Text, "Kafka、p99") {
		t.Fatalf("词语提示格式错误 %s", data)
	}

	cancel, err := json.Marshal(command("finish-task", "task", taskInput(map[string]string{"directive": "cancel"})))
	if err != nil {
		t.Fatal(err)
	}
	const want = `{"header":{"action":"finish-task","task_id":"task","streaming":"duplex"},"payload":{"input":{"directive":"cancel"}}}`
	if string(cancel) != want {
		t.Fatalf("合成取消指令 = %s", cancel)
	}
}

func TestRecognitionMessage(t *testing.T) {
	base := time.Now().Add(-time.Second)
	for _, tc := range []struct {
		name     string
		payload  string
		previous string
		ok       bool
		begin    bool
		final    bool
	}{
		{"句首", `{"sentence_id":1,"sentence_begin":true}`, "", true, true, false},
		{"定稿", `{"sentence_id":1,"text":"Redis","sentence_end":true,"end_time":300}`, "task/1", true, false, true},
		{"心跳", `{"sentence_id":0,"heartbeat":true}`, "", false, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var wire taskEvent
			text := `{"header":{"event":"result-generated","task_id":"task"},"payload":{"output":{"sentence":` + tc.payload + `},"usage":{"duration":0.3}}}`
			if err := json.Unmarshal([]byte(text), &wire); err != nil {
				t.Fatal(err)
			}
			got, ok := recognize(wire, tc.previous, base)
			if ok != tc.ok || got.Begin != tc.begin || got.Final != tc.final {
				t.Fatalf("解码结果 %+v %v", got, ok)
			}
			if tc.final && (got.Text != "Redis" || got.ID != "task/1" || got.Duration != 0.3 || !got.EndAt.Equal(base.Add(300*time.Millisecond))) {
				t.Fatalf("定稿内容不完整 %+v", got)
			}
		})
	}
}
