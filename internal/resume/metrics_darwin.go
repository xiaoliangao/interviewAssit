package resume

import (
	"os"
	"syscall"
)

func peakRSS(process *os.ProcessState) int64 {
	if usage, ok := process.SysUsage().(*syscall.Rusage); ok {
		return usage.Maxrss
	}
	return 0
}
