package ipc

import (
	"strings"
	"testing"
)

func TestWindowsSocketPathLength(t *testing.T) {
	for _, tt := range []struct {
		path string
		ok   bool
	}{
		{strings.Repeat("a", 107), true},
		{strings.Repeat("a", 108), false},
		{strings.Repeat("中", 36), false},
	} {
		if err := checkSocketPath(tt.path); (err == nil) != tt.ok {
			t.Fatalf("%d 字节的路径：%v", len(tt.path), err)
		}
	}
}
