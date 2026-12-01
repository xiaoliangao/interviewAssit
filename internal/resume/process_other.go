//go:build !windows

package resume

import "os/exec"

func hideTypstConsole(*exec.Cmd) {}
