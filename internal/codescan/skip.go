package codescan

import (
	"path"
	"strings"
	"unicode/utf8"
)

func Skip(rel string, size int64, head []byte) SkipReason {
	parts := strings.Split(strings.ToLower(rel), "/")
	name := parts[len(parts)-1]
	for _, dir := range parts[:len(parts)-1] {
		switch dir {
		case ".git", ".hg", ".svn":
			return SkipVCS
		case "vendor", "node_modules", "bower_components", ".venv", "venv", "virtualenv", "pods", ".gradle":
			return SkipDeps
		case "dist", "build", "target", "out", ".next", ".nuxt", ".output", "__pycache__", "obj":
			return SkipBuild
		}
	}
	switch name {
	case ".git", ".hg", ".svn":
		return SkipVCS
	}
	if strings.HasPrefix(name, ".env") {
		return SkipEnv
	}
	for _, prefix := range []string{"id_rsa", "id_ed25519", "id_ecdsa", "id_dsa"} {
		if strings.HasPrefix(name, prefix) {
			return SkipCert
		}
	}
	switch path.Ext(name) {
	case ".pem", ".key", ".p12", ".pfx", ".crt", ".cer", ".der", ".jks", ".keystore", ".pub", ".ppk", ".p8", ".csr":
		return SkipCert
	case ".class", ".o", ".obj", ".a", ".lib", ".so", ".dylib", ".dll", ".exe", ".pyc", ".pyo", ".wasm", ".jar":
		return SkipBuild
	}
	switch name {
	case "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb",
		"go.sum", "cargo.lock", "composer.lock", "gemfile.lock", "pipfile.lock", "poetry.lock", "uv.lock", "deno.lock":
		return SkipBuild
	}
	if strings.HasSuffix(name, ".min.js") || strings.HasSuffix(name, ".min.css") ||
		strings.HasSuffix(name, ".js.map") || strings.HasSuffix(name, ".css.map") {
		return SkipBuild
	}
	if size > MaxFileBytes {
		return SkipLarge
	}
	// 只有采样在文件结束前停下时，末尾才可能是被截断的字符。
	truncated := int64(len(head)) < size
	for len(head) > 0 {
		if head[0] == 0 {
			return SkipBinary
		}
		r, n := utf8.DecodeRune(head)
		if r == utf8.RuneError && n == 1 {
			if truncated && !utf8.FullRune(head) {
				break
			}
			return SkipBinary
		}
		head = head[n:]
	}
	return ""
}
