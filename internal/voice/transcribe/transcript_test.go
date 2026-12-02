package transcribe

import "testing"

func TestTranscriptText(t *testing.T) {
	one, two := 0, 1
	for _, tc := range []struct {
		name     string
		channels []int
		input    []channel
		want     string
		bad      bool
	}{
		{"同人合并与换人", []int{0}, []channel{{Sentences: []sentence{{0, "介绍一下。", &one}, {100, "从项目开始。", &one}, {200, "好的。", &two}, {300, "请继续。", &one}}}}, "说话人 1：介绍一下。从项目开始。\n说话人 2：好的。\n说话人 1：请继续。", false},
		{"英文边界", nil, []channel{{Sentences: []sentence{{0, "Go", &one}, {100, "runtime", &one}}}}, "说话人 1：Go runtime", false},
		{"说话人缺失", []int{0}, []channel{{Sentences: []sentence{{0, "问题。", nil}, {1, "回答。", &one}}}}, "说话人未区分：问题。\n说话人 1：回答。", false},
		{"只有整段", nil, []channel{{Text: "完整发言。"}}, "说话人未区分：完整发言。", false},
		{"按时间交错声道", []int{0, 1}, []channel{{ID: 0, Sentences: []sentence{{0, "开头", nil}, {10, "结尾", nil}}}, {ID: 1, Sentences: []sentence{{5, "回答", nil}}}}, "声道 1：开头\n声道 2：回答\n声道 1：结尾", false},
		{"缺声道", []int{0, 1}, []channel{{ID: 0, Text: "只有一侧。"}}, "", true},
		{"静音", []int{0}, []channel{{ID: 0}}, "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			doc := transcript{Channels: tc.input}
			doc.Properties.Channels = tc.channels
			got, err := doc.text()
			if (err != nil) != tc.bad || got != tc.want {
				t.Fatalf("得到 %q, %v", got, err)
			}
		})
	}
}
