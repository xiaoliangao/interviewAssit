package github

import "testing"

func TestAbilityCodeRequiresVerifiedLineRange(t *testing.T) {
	set := evidenceSet{
		files: map[string]evidenceText{
			"code": {path: "queue.go", text: "package queue\nfunc ack() {}"},
			"docs": {path: "README.md", text: "消息队列消费说明"},
		},
		commits: map[string]evidenceText{"abcdef0": {hash: "abcdef0", text: "消息队列消费"}},
	}
	for _, test := range []struct {
		input citation
		want  bool
	}{
		{citation{Kind: "file", Target: "code", LineStart: 2, LineEnd: 2}, true},
		{citation{Kind: "file", Target: "code"}, false},
		{citation{Kind: "file", Target: "docs", LineStart: 1}, false},
		{citation{Kind: "file", Target: "code", LineStart: 3}, false},
		{citation{Kind: "commit", Target: "abcdef0"}, false},
	} {
		source, _, ok := set.resolve(test.input)
		if (ok && source.AbilityCodeVerified) != test.want {
			t.Fatalf("出处 %+v 的已核验代码标志 = %v", test.input, source.AbilityCodeVerified)
		}
	}
}
