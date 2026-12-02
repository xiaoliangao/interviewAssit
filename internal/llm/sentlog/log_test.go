package sentlog

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"
)

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func openTestLog(t *testing.T, root string, clock func() time.Time) *Log {
	t.Helper()
	l, err := Open(root, clock)
	must(t, err)
	return l
}

func TestAppendAndRecent(t *testing.T) {
	for _, tc := range []struct {
		name                      string
		report, midnight, partial bool
	}{
		{"有用量", true, false, false}, {"未报告用量", false, false, false}, {"跨日补用量", true, true, false}, {"半行后重启并追加", true, false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			now := time.Date(2026, 12, 2, 23, 59, 0, 0, time.UTC)
			clock := func() time.Time { return now }
			root := t.TempDir()
			l := openTestLog(t, root, clock)
			part := Part{Role: "user", Text: strings.Repeat("x", 100<<10) + "⟦NAME_1⟧"}
			want := SentRecord{Task: "test", Provider: "fixture", Model: "fixture", Parts: []Part{part}}
			a := l.Track(want)
			want.At, want.Replacements = now.UnixMilli(), 1
			a.Start()
			file := filepath.Join(l.dir, now.Format(time.DateOnly)+".jsonl")
			first, err := os.ReadFile(file)
			must(t, err)
			original, err := os.Stat(file)
			must(t, err)
			var sent rowHeader
			if json.Unmarshal(first, &sent) != nil || sent.Kind != "sent" || sent.ID == "" {
				t.Fatal("发送行无效")
			}
			if tc.midnight {
				now = now.Add(time.Minute)
			}
			if tc.report {
				want.InputTokens, want.OutputTokens = new(int64(120)), new(int64(34))
			}
			must(t, a.Finish(want.InputTokens, want.OutputTokens))
			data, err := os.ReadFile(file)
			must(t, err)
			after, err := os.Stat(file)
			must(t, err)
			if !os.SameFile(original, after) || !bytes.HasPrefix(data, first) {
				t.Fatal("更新用量时替换了分段或改写了正文")
			}
			extra := data[len(first):]
			if tc.report {
				var u rowHeader
				if json.Unmarshal(extra, &u) != nil || u != (rowHeader{"usage", sent.ID}) || bytes.Contains(extra, []byte(`"parts"`)) {
					t.Fatal("补用量行无效")
				}
			} else if len(extra) > 0 {
				t.Fatal("缺少用量时追加了多余数据")
			}
			t.Logf("正文 %d 字节，sent 追加 %d 字节，usage 追加 %d 字节", len(part.Text), len(first), len(extra))
			if tc.partial {
				f, err := os.OpenFile(file, os.O_WRONLY|os.O_APPEND, 0)
				must(t, err)
				_, err = f.WriteString(`{"kind":"sent","id":"unfinished"`)
				must(t, errors.Join(err, f.Close()))
			}
			l = openTestLog(t, root, clock)
			second := l.Track(SentRecord{Task: "second", Parts: []Part{}})
			second.Start()
			must(t, second.Finish(nil, nil))
			if second.ticket.id == sent.ID {
				t.Fatal("重启后复用了请求标识")
			}
			l = openTestLog(t, root, clock)
			got, err := l.Recent(2)
			must(t, err)
			if len(got) != 2 || got[0].Task != "second" || !reflect.DeepEqual(got[1], want) {
				t.Fatal("重启后发送正文、次序或用量不符")
			}
			got, err = l.Recent(1)
			if err != nil || len(got) != 1 || got[0].Task != "second" {
				t.Fatalf("限量读取错误：%v", err)
			}
			if runtime.GOOS != "windows" {
				for path, mode := range map[string]os.FileMode{l.dir: 0700, file: 0600} {
					info, err := os.Stat(path)
					if err != nil || info.Mode().Perm() != mode {
						t.Fatalf("权限错误：%s %v %v", path, info, err)
					}
				}
			}
		})
	}
}

func TestSegmentRetention(t *testing.T) {
	type day struct{ age, count, textBytes int }
	for _, tc := range []struct {
		name       string
		segments   []day
		rollover   bool
		wantDays   []int
		wantRecent int
	}{
		{"十四个自然日", []day{{14, 1, 0}, {13, 1, 0}, {0, 1, 0}}, false, []int{13, 0}, 2},
		{"按条数整段删除", []day{{2, 2, 0}, {1, 298, 0}, {0, 1, 0}}, false, []int{1, 0}, 299},
		{"按字节整段删除", []day{{1, 20, 1 << 20}, {0, 1, 0}}, false, []int{0}, 1},
		{"最新单段允许超额", []day{{0, 301, 0}}, false, []int{0}, 300},
		{"同日超额到换日清理", []day{{1, 299, 0}, {0, 1, 0}}, true, []int{0, -1}, 3},
	} {
		t.Run(tc.name, func(t *testing.T) {
			base := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
			now := base
			root := t.TempDir()
			dir := filepath.Join(root, "model-sent")
			must(t, os.Mkdir(dir, 0700))
			for _, old := range []string{"model-sent.jsonl", ".model-sent-123"} {
				must(t, os.WriteFile(filepath.Join(root, old), []byte("old"), 0600))
			}
			filename := func(age int) string { return base.AddDate(0, 0, -age).Format(time.DateOnly) + ".jsonl" }
			for _, d := range tc.segments {
				f, err := os.Create(filepath.Join(dir, filename(d.age)))
				must(t, err)
				encoder := json.NewEncoder(f)
				record := SentRecord{At: base.AddDate(0, 0, -d.age).UnixMilli(), Parts: []Part{{Role: "user", Text: strings.Repeat("x", d.textBytes)}}}
				for i := range d.count {
					must(t, encoder.Encode(struct {
						rowHeader
						SentRecord
					}{rowHeader{"sent", fmt.Sprintf("%d-%d", d.age, i)}, record}))
				}
				must(t, f.Close())
			}
			l := openTestLog(t, root, func() time.Time { return now })
			for _, old := range []string{"model-sent.jsonl", ".model-sent-123"} {
				if _, err := os.Stat(filepath.Join(root, old)); !errors.Is(err, os.ErrNotExist) {
					t.Fatalf("旧文件 %s：%v", old, err)
				}
			}
			if tc.rollover {
				l.Track(SentRecord{}).Start()
				if _, err := os.Stat(filepath.Join(dir, filename(1))); err != nil {
					t.Fatal("同日写入提前清理了分段", err)
				}
				now = now.AddDate(0, 0, 1)
				l.Track(SentRecord{}).Start()
			}
			files, err := os.ReadDir(dir)
			if err != nil || len(files) != len(tc.wantDays) {
				t.Fatalf("留存分段 %v，预期 %v，%v", files, tc.wantDays, err)
			}
			for i, age := range tc.wantDays {
				if files[i].Name() != filename(age) {
					t.Fatalf("留存分段 %v，预期 %v", files, tc.wantDays)
				}
			}
			records, err := l.Recent(0)
			if err != nil || len(records) != tc.wantRecent {
				t.Fatalf("实际 %d 条，预期 %d，%v", len(records), tc.wantRecent, err)
			}
		})
	}
}
