package resumetailor

import (
	_ "embed"
	"strings"
)

//go:embed SKILL.md
var guide string

// Guide 是发给模型的做法说明。开头的 YAML（name、version）只给人看：
// 「name: resume-tailor」会被脱敏层当成人名换成占位符，所以不发。
func Guide() string {
	if rest, ok := strings.CutPrefix(guide, "---\n"); ok {
		if _, body, found := strings.Cut(rest, "\n---\n"); found {
			return strings.TrimLeft(body, "\n")
		}
	}
	return guide
}
