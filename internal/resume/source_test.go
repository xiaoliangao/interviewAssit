package resume

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestSourceKeepsContentLiteral(t *testing.T) {
	tests := []struct {
		name  string
		input string
		want  string
	}{
		{"标记字符", "\\ \" # * _ @ $ < > [ ] { } " + string(rune(96)), "\\ \" # * _ @ $ < > [ ] { } " + string(rune(96))},
		{"代码外观", "#read(\"/etc/passwd\") #import", "#read(\"/etc/passwd\") #import"},
		{"两个字符的转义外观", "\\n \\u{20} \\\"", "\\n \\u{20} \\\""},
		{"换行和控制字符", "前\r\n中\r后\t项\x00\x1f\x7f\u008D", "前\n中\n后 项"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			data, _ := prepare(Resume{Name: tt.input})
			source, err := sourceFor(data, layouts[0], 1, true)
			if err != nil {
				t.Fatal(err)
			}

			first, _, _ := strings.Cut(string(source), "\n")
			const prefix = "#let data = json(bytes("
			if !strings.HasPrefix(first, prefix) || !strings.HasSuffix(first, "))") {
				t.Fatalf("数据表达式被改变：%q", first)
			}
			var raw string
			if err := json.Unmarshal([]byte(first[len(prefix):len(first)-2]), &raw); err != nil {
				t.Fatal(err)
			}
			var decoded renderData
			if err := json.Unmarshal([]byte(raw), &decoded); err != nil {
				t.Fatal(err)
			}
			if decoded.Name != tt.want {
				t.Fatalf("got %q, want %q", decoded.Name, tt.want)
			}
		})
	}
}

func TestNextDensity(t *testing.T) {
	for _, tt := range []struct {
		name                   string
		density, pages, target int
		want                   bool
	}{
		{"少于目标不扩大", 0, 1, 2, false},
		{"等于目标不收紧", 0, 2, 2, false},
		{"超出则收一档", 0, 2, 1, true},
		{"还超则收第二档", 1, 2, 1, true},
		{"收一档已够", 1, 1, 1, false},
		{"到最后一档不再收", 2, 2, 1, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := nextDensity(tt.density, 2, tt.pages, tt.target); got != tt.want {
				t.Errorf("got %v, want %v", got, tt.want)
			}
		})
	}
}
