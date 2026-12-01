package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"strings"
	"testing"
)

// 系统对话框都要挂在发起调用的窗口上（12-01）：macOS 上不给窗口时面板不出现、直接按取消返回，
// 导入简历、添加附件曾因此选不了文件。SaveCopy 内部不带窗口，不能用。
func TestDialogsHaveParent(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	fset := token.NewFileSet()
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(fset, name, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(file, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.SelectorExpr:
				if n.Sel.Name == "SaveCopy" {
					t.Errorf("%s：SaveCopy 不带窗口，改用带 Parent 的 Dialog.Save", fset.Position(n.Pos()))
				}
			case *ast.CompositeLit:
				sel, ok := n.Type.(*ast.SelectorExpr)
				if !ok || (sel.Sel.Name != "OpenDialogOptions" && sel.Sel.Name != "SaveDialogOptions") {
					return true
				}
				for _, elt := range n.Elts {
					if kv, ok := elt.(*ast.KeyValueExpr); ok {
						if key, ok := kv.Key.(*ast.Ident); ok && key.Name == "Parent" {
							return true
						}
					}
				}
				t.Errorf("%s：%s 没给 Parent", fset.Position(n.Pos()), sel.Sel.Name)
			}
			return true
		})
	}
}
