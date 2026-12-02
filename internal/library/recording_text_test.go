package library

import (
	"slices"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestSplitNote(t *testing.T) {
	full := strings.Repeat("面", maxNoteRunes)
	for _, tc := range []struct {
		name, text string
		limit      int
		want       []string
	}{
		{"空文本", "", 3, nil},
		{"边界", full, maxNoteRunes, []string{full}},
		{"超过上限", full + "末", maxNoteRunes, []string{full, "末"}},
		{"按换人分段", "问。\n答。\n结尾", 5, []string{"问。\n", "答。\n结尾"}},
		{"保留句末标点", "甲😀。回答完毕", 5, []string{"甲😀。", "回答完毕"}},
		{"连续超长发言", "甲😀乙丙丁戊庚", 3, []string{"甲😀乙", "丙丁戊", "庚"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			parts := splitNote(tc.text, tc.limit)
			if !slices.Equal(parts, tc.want) || strings.Join(parts, "") != tc.text {
				t.Fatalf("分段错误，得到 %d 段", len(parts))
			}
			for _, p := range parts {
				if !utf8.ValidString(p) || utf8.RuneCountInString(p) > tc.limit {
					t.Fatal("分段超限或字符损坏")
				}
			}
		})
	}
}
