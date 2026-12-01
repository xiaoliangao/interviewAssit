package voice

import "slices"

type LatencyStats struct {
	N      int   `json:"n"`
	Median int64 `json:"medianMs"`
	P90    int64 `json:"p90Ms"`
}

func (s LatencyStats) Pass() bool {
	return s.N > 0 && s.Median <= 1500 && s.P90 <= 2500
}

func MeasureLatency(milliseconds []int64) LatencyStats {
	values := slices.Clone(milliseconds)
	slices.Sort(values)
	n := len(values)
	if n == 0 {
		return LatencyStats{}
	}
	low, high := values[(n-1)/2], values[n/2]
	return LatencyStats{N: n, Median: low + (high-low)/2, P90: values[(9*n+9)/10-1]}
}
