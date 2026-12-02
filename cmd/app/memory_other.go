//go:build (!darwin || ios) && !windows

package main

import (
	"errors"

	"github.com/egoist/mygo"
)

func measureMemory() error { return errors.New("内存测量需要 macOS") }

// 仅在命令行自检时设置输出目录。
var memoryCheckDir string

func startMemoryCheck() (func(*mygo.Window), error) {
	return nil, errors.New("内存测量需要 macOS")
}
