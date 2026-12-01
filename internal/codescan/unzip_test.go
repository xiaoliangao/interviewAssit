package codescan

import (
	"archive/zip"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

type zipTestEntry struct {
	name string
	data string
	mode fs.FileMode
}

func makeTestZip(t *testing.T, dir string, entries []zipTestEntry) string {
	t.Helper()
	src := filepath.Join(dir, "upload.zip")
	file, err := os.Create(src)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	writer := zip.NewWriter(file)
	for _, entry := range entries {
		header := &zip.FileHeader{Name: entry.name, Method: zip.Deflate}
		header.SetMode(entry.mode)
		out, err := writer.CreateHeader(header)
		if err != nil {
			t.Fatal(err)
		}
		if entry.data != "" {
			if _, err := out.Write([]byte(entry.data)); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
	return src
}

func TestUnzip(t *testing.T) {
	for _, tt := range []struct {
		name    string
		entries []zipTestEntry
		limits  Limits
		root    string
		bytes   int64
		files   int
	}{
		{
			name: "zipball",
			entries: []zipTestEntry{
				{name: "repo/src/app.go", data: "hello", mode: 0o777},
				{name: "repo/", mode: fs.ModeDir | 0o700},
				{name: "repo/README.md", data: "world"},
				{name: "repo/empty"},
			},
			limits: Limits{MaxFiles: 3, MaxBytes: 10}, root: "repo", bytes: 10, files: 3,
		},
		{name: "implicit root", entries: []zipTestEntry{{name: "repo/app.go"}}, root: "repo", files: 1},
		{name: "top-level file", entries: []zipTestEntry{{name: "README.md"}}, files: 1},
		{name: "multiple roots", entries: []zipTestEntry{{name: "a/x"}, {name: "b/y"}}, files: 2},
		{name: "empty"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			dir := t.TempDir()
			src := makeTestZip(t, dir, tt.entries)
			dest := filepath.Join(dir, "dest")
			want := Unpacked{Dir: dest, Root: tt.root, Bytes: tt.bytes, Files: tt.files}
			if got, err := Unzip(src, dest, tt.limits); err != nil || got != want {
				t.Fatalf("Unzip() = %+v, %v, want %+v", got, err, want)
			}
			err := filepath.WalkDir(dest, func(name string, entry fs.DirEntry, err error) error {
				if err != nil || runtime.GOOS == "windows" {
					return err
				}
				info, err := entry.Info()
				if err != nil {
					return err
				}
				want := fs.FileMode(0o444)
				if entry.IsDir() {
					want = 0o755
				}
				if info.Mode().Perm() != want {
					t.Errorf("%s mode = %o, want %o", name, info.Mode().Perm(), want)
				}
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
			for _, entry := range tt.entries {
				if entry.mode.IsDir() {
					continue
				}
				got, err := os.ReadFile(filepath.Join(dest, filepath.FromSlash(entry.name)))
				if err != nil || string(got) != entry.data {
					t.Fatalf("%s content = %q, %v, want %q", entry.name, got, err, entry.data)
				}
			}
		})
	}
}

func TestUnzipRejectsInvalidEntries(t *testing.T) {
	for _, tt := range []struct {
		name   string
		entry  zipTestEntry
		limits Limits
		want   string
	}{
		{"parent path", zipTestEntry{name: "../outside"}, Limits{}, "不安全的路径"},
		{"nested parent", zipTestEntry{name: "repo/../outside"}, Limits{}, "不安全的路径"},
		{"absolute path", zipTestEntry{name: "/outside"}, Limits{}, "不安全的路径"},
		{"drive path", zipTestEntry{name: "C:/outside"}, Limits{}, "不安全的路径"},
		{"backslash", zipTestEntry{name: `repo\outside`}, Limits{}, "不安全的路径"},
		{"symlink", zipTestEntry{name: "repo/link", mode: fs.ModeSymlink}, Limits{}, "非普通文件"},
		{"symlink with slash", zipTestEntry{name: "repo/link/", mode: fs.ModeSymlink}, Limits{}, "非普通文件"},
		{"device", zipTestEntry{name: "repo/device", mode: fs.ModeDevice}, Limits{}, "非普通文件"},
		{"pipe", zipTestEntry{name: "repo/pipe", mode: fs.ModeNamedPipe}, Limits{}, "非普通文件"},
		{"compressed body", zipTestEntry{name: "repo/fill", data: strings.Repeat("z", 64<<10)}, Limits{MaxBytes: 128}, "超过 128 字节"},
		{"combined size", zipTestEntry{name: "repo/second", data: "ab"}, Limits{MaxBytes: 3}, "超过 3 字节"},
		{"file count", zipTestEntry{name: "repo/second"}, Limits{MaxFiles: 1}, "超过 1 个"},
		{"duplicate file", zipTestEntry{name: "repo/./first"}, Limits{}, "无法新建压缩包中的文件"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			dir := t.TempDir()
			if tt.name == "absolute path" {
				tt.entry.name = filepath.ToSlash(filepath.Join(dir, "outside"))
			}
			src := makeTestZip(t, dir, []zipTestEntry{{name: "repo/first", data: "ab"}, tt.entry})
			dest := filepath.Join(dir, "dest")
			got, err := Unzip(src, dest, tt.limits)
			if err == nil || !strings.Contains(err.Error(), tt.want) || got != (Unpacked{}) {
				t.Fatalf("Unzip() = %+v, %v, want zero result and %q", got, err, tt.want)
			}
			for _, name := range []string{dest, filepath.Join(dir, "outside")} {
				if _, err := os.Lstat(name); !os.IsNotExist(err) {
					t.Errorf("%s still exists or failed to stat: %v", name, err)
				}
			}
		})
	}
}

func TestUnzipPreservesExistingDestination(t *testing.T) {
	dir := t.TempDir()
	src := makeTestZip(t, dir, nil)
	if _, err := Unzip(src, dir, Limits{}); err == nil || !strings.Contains(err.Error(), "目录已存在") {
		t.Fatalf("Unzip() error = %v, want existing directory error", err)
	}
	if _, err := os.Stat(src); err != nil {
		t.Fatal(err)
	}
}
