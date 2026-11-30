//go:build !darwin

package resume

import "os"

func peakRSS(*os.ProcessState) int64 { return 0 }
