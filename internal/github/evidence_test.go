package github

import (
	"reflect"
	"strings"
	"testing"
)

func TestOwnCommit(t *testing.T) {
	who := account{Login: "username", ID: 101}
	emails := authorEmails(who, []string{"canary@example.invalid", " name@example.com "})
	for _, tc := range []struct {
		name, login, email string
		want               bool
	}{
		{"登录名", "USERname", "", true},
		{"数字和登录名", "", "101+USERNAME@users.noreply.github.com", true},
		{"仅登录名", "", "Username@users.noreply.github.com", true},
		{"登记邮箱", "", "  Canary@Example.Invalid ", true},
		{"补充邮箱", "", "name@example.com", true},
		{"其他账号", "friend", "110+username@users.noreply.github.com", false},
		{"缺少作者", "", "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := ownCommit(commit{Login: tc.login, Email: tc.email}, who, emails); got != tc.want {
				t.Fatalf("本人提交 = %v，应为 %v", got, tc.want)
			}
		})
	}
}

func TestEvidenceCheck(t *testing.T) {
	e := evidenceSet{
		sections: map[string]evidenceText{"功能": {text: "提供商品搜索，120ms", path: "README.md", title: "功能"}},
		commits:  map[string]evidenceText{"a3f9c1e": {text: "p99 由 120ms 降至 15ms", hash: "a3f9c1e"}},
		files:    map[string]evidenceText{"F1": {text: "返回商品缓存\n测试 24ms\n达到每秒 2000 条", path: "cache/item.go"}},
	}
	readme := citation{Kind: "readme", Target: "功能"}
	change := citation{Kind: "commit", Target: "a3f9c1e"}
	file := citation{Kind: "file", Target: "F1"}
	for _, tc := range []struct {
		name, text string
		cites      []citation
		sources    int
		missing    []string
	}{
		{"出处存在", "提供商品搜索", []citation{readme}, 1, nil},
		{"缺小节", "提供商品搜索", []citation{{Kind: "readme", Target: "不存在"}}, 0, nil},
		{"无效提交", "120ms", []citation{{Kind: "commit", Target: "ffffaaa"}}, 0, []string{"120ms"}},
		{"未读文件", "提供商品搜索", []citation{{Kind: "file", Target: "F2"}}, 0, nil},
		{"所有数字匹配", "p99 由 120ms 降至 15ms", []citation{change, file}, 2, nil},
		{"不存在的数字", "p99 由 120ms 降至 5ms", []citation{change}, 1, []string{"5ms"}},
		{"单位不一致", "耗时 15s", []citation{change}, 1, []string{"15s"}},
		{"引用行外", "24ms", []citation{{Kind: "file", Target: "F1", LineStart: 1, LineEnd: 1}}, 1, []string{"24ms"}},
		{"引用行不存在", "24ms", []citation{{Kind: "file", Target: "F1", LineStart: 9}}, 0, []string{"24ms"}},
		{"引用行匹配", "24ms", []citation{{Kind: "file", Target: "F1", LineStart: 2}}, 1, nil},
		{"组合证据", "日活 2000，p99 由 120ms 降至 15ms", []citation{change, file}, 2, nil},
		{"日活数字缺失", "日活 2000", []citation{readme}, 1, []string{"2000"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			sources, missing := e.checked(tc.text, tc.cites)
			if len(sources) != tc.sources || !reflect.DeepEqual(missing, tc.missing) {
				t.Fatalf("出处 = %d，缺失数字 = %v，应为 %d / %v", len(sources), missing, tc.sources, tc.missing)
			}
			if _, ok := e.point(tc.text, tc.cites); ok != (tc.sources > 0 && len(tc.missing) == 0) {
				t.Fatalf("要点保留 = %v", ok)
			}
		})
	}
}

func TestCompanyReasons(t *testing.T) {
	companies := []string{"美团", "Acme"}
	for _, tc := range []struct {
		name  string
		org   bool
		input []protectedText
		want  string
	}{
		{"组织账号", true, nil, "仓库属于组织账号"},
		{"README", false, []protectedText{{"README ", "美团订单服务"}}, "README 提及「美团」"},
		{"远程地址", false, []protectedText{{"远程地址", "git@github.com:ACME-CORP/example.git"}}, "远程地址提及「Acme」"},
		{"代码注释", false, []protectedText{{"代码注释", commentText("const url = \"https://example.invalid/Acme\"; /* 美团\n 维护 */")}}, "代码注释提及「美团」"},
		{"字串", false, []protectedText{{"代码注释", commentText("const url = \"https://example.invalid/Acme\"")}}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := strings.Join(companyReasons(tc.org, companies, tc.input...), "、"); got != tc.want {
				t.Fatalf("提醒 = %q，应为 %q", got, tc.want)
			}
		})
	}
}
