package pagescripts

import (
	"io/fs"
	"path"
	"regexp"
	"strings"
	"testing"
)

func TestScriptsHaveSchemasAndStayInDOM(t *testing.T) {
	forbidden := regexp.MustCompile(`(?i)\b(?:fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource|requestSubmit)\b|\b(?:import|eval)\s*\(|\bnew\s+Function\b|\bwindow\s*\.\s*open\b|\blocation\s*=(?:[^=]|$)|\.\s*submit\s*\(`)
	err := fs.WalkDir(scripts, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		if path.Ext(name) != ".js" && path.Ext(name) != ".inc" {
			return nil
		}
		if path.Ext(name) == ".js" {
			script, ok := registeredScripts[strings.TrimSuffix(name, ".js")]
			if !ok || script.schema == nil {
				t.Errorf("%s 缺少已编译的返回值 schema", name)
			}
		}
		body, err := scripts.ReadFile(name)
		if err != nil {
			return err
		}
		if forbidden.Match(body) {
			t.Errorf("%s 包含禁止的页面 API", name)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
