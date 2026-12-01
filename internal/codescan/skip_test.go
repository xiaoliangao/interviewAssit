package codescan

import (
	"strings"
	"testing"
)

func TestSkip(t *testing.T) {
	for _, tt := range []struct {
		path string
		size int64
		head string
		want SkipReason
	}{
		{path: "pkg/.ENV.local", want: SkipEnv},
		{path: "config/.envrc", want: SkipEnv},
		{path: "config/development.env.json"},
		{path: "test/server.PFX", want: SkipCert},
		{path: "config/id_ed25519.backup", want: SkipCert},
		{path: "a/node_modules/b.js", want: SkipDeps},
		{path: "a/Pods/b.swift", want: SkipDeps},
		{path: "a/pkg/vendorized/main.go"},
		{path: "dist/client.js", want: SkipBuild},
		{path: "assets/client.MIN.JS", want: SkipBuild},
		{path: "factory/example.class", want: SkipBuild},
		{path: "sub/Go.Sum", want: SkipBuild},
		{path: "sub/.Git/objects/1f/abcdef", want: SkipVCS},
		{path: ".git", want: SkipVCS},
		{path: "a/.svn/entries", want: SkipVCS},
		{path: "a/.github/workflows/ci.yml"},
		{path: "a.go", size: MaxFileBytes + 1, want: SkipLarge},
		{path: "a.go", size: MaxFileBytes},
		{path: "logo", head: "a\x00z", want: SkipBinary},
		{path: "text", head: "a\xffz", want: SkipBinary},
		{path: "text", head: "a\xe4\x00", size: 50, want: SkipBinary},
		{path: "text", head: "a中国�"},
		{path: "text", head: "a\xe4\xb8", size: 3, want: SkipBinary},
		{path: "text", head: strings.Repeat("a", 8190) + "\xe4\xb8", size: 8193},
	} {
		t.Run(tt.path, func(t *testing.T) {
			if got := Skip(tt.path, tt.size, []byte(tt.head)); got != tt.want {
				t.Errorf("Skip() = %q, want %q", got, tt.want)
			}
		})
	}
}
