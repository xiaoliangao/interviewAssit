package resume

import (
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestPlatformFonts(t *testing.T) {
	winDir := t.TempDir()
	fontDir := filepath.Join(winDir, "Fonts")
	for _, tt := range []struct {
		goos, binary string
		files, names []string
	}{
		{"darwin", "typst",
			[]string{"Songti.ttc", "Times New Roman.ttf", "Times New Roman Bold.ttf", "Hiragino Sans GB.ttc", "Times New Roman Italic.ttf", "Menlo.ttc"},
			[]string{"Songti SC", "Hiragino Sans GB", "Menlo"}},
		{"windows", "typst.exe",
			[]string{"simsun.ttc", "times.ttf", "timesbd.ttf", "simhei.ttf", "msyh.ttc", "timesi.ttf", "consola.ttf"},
			[]string{"SimSun", "SimHei", "Microsoft YaHei", "Consolas"}},
	} {
		t.Run(tt.goos, func(t *testing.T) {
			fonts := platformFontPaths(tt.goos, winDir)
			renderer := Renderer{fonts: fonts}
			var files []string
			for _, template := range layouts {
				for _, path := range renderer.fontFiles(template) {
					if fonts.windows && filepath.Dir(path) != fontDir {
						t.Fatalf("字体目录 = %q，应为 %q", filepath.Dir(path), fontDir)
					}
					name := filepath.Base(path)
					if !slices.Contains(files, name) {
						files = append(files, name)
					}
				}
				source, err := sourceFor(renderData{}, template, 0, false, fonts.windows)
				if err != nil {
					t.Fatal(err)
				}
				for _, name := range tt.names {
					if !strings.Contains(string(source), `"`+name+`"`) {
						t.Fatalf("%s 缺少字体 %s", template.key, name)
					}
				}
			}
			if !slices.Equal(files, tt.files) || typstExecutable(tt.goos) != tt.binary {
				t.Fatalf("字体文件 = %v，程序 = %s", files, typstExecutable(tt.goos))
			}
		})
	}
}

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
			source, err := sourceFor(data, layouts[0], 1, true, false)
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

func FuzzSourceKeepsContentLiteral(f *testing.F) {
	for _, seed := range []string{"#read(\"/etc/passwd\")", "\\\\u{20}\r\n\t\x00", "斜体标记 * _ @ \" 引号", "中英混排 🫠"} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, text string) {
		item := Item{ID: "example", Parts: []Part{{Text: text}}}
		data, _ := prepare(Resume{Name: text, Summary: []Item{item}})
		source, err := sourceFor(data, layouts[0], 0, true, false)
		if err != nil {
			t.Fatal(err)
		}
		first, _, _ := strings.Cut(string(source), "\n")
		literal, ok := strings.CutPrefix(first, "#let data = json(bytes(")
		if !ok || !strings.HasSuffix(literal, "))") {
			t.Fatal("内容改变了 Typst 的数据表达式")
		}
		var raw string
		if err := json.Unmarshal([]byte(strings.TrimSuffix(literal, "))")), &raw); err != nil {
			t.Fatal(err)
		}
		var result renderData
		if err := json.Unmarshal([]byte(raw), &result); err != nil {
			t.Fatal(err)
		}
		want := CleanText(text)
		if result.Name != want || (strings.TrimSpace(want) != "" &&
			(len(result.Summary) != 1 || result.Summary[0].Parts[0].Text != want)) {
			t.Fatal("渲染数据改变了清理后的原文")
		}
	})
}
