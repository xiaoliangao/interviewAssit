package intake

import (
	"cmp"
	"slices"
	"strings"

	"cv/internal/resume"
)

const (
	lineTolerance = 2
	wordGap       = 1
	minColumnRows = 3
)

// PDFPageText 供导入和投递快照共用，保证两处核对的是相同顺序的原文。
func PDFPageText(page resume.PDFPage) string {
	if len(page.TextRuns) == 0 {
		return page.Text
	}
	runs := slices.Clone(page.TextRuns)
	slices.SortStableFunc(runs, func(a, b resume.PDFTextRun) int {
		return cmp.Compare(a.Y, b.Y)
	})
	var text strings.Builder
	for i, block := range layoutBlocks(runs, 0) {
		if i > 0 {
			text.WriteString("\n\n")
		}
		writeLines(&text, block)
	}
	return text.String()
}

// runs 始终按基线排序；水平切分只在某个子区确实有分栏时才改变段落。
func layoutBlocks(runs []resume.PDFTextRun, depth int) [][]resume.PDFTextRun {
	leaf := [][]resume.PDFTextRun{runs}
	// 极端坐标可能每次只剥下一行，限制递归后仍保留全部文字。
	if len(runs) < 2*minColumnRows || depth >= 32 {
		return leaf
	}
	if x, ok := columnCut(runs); ok {
		var left, right []resume.PDFTextRun
		for _, run := range runs {
			if run.X < x {
				left = append(left, run)
			} else {
				right = append(right, run)
			}
		}
		return append(layoutBlocks(left, depth+1), layoutBlocks(right, depth+1)...)
	}
	if i := horizontalCut(runs); i > 0 {
		top := layoutBlocks(runs[:i], depth+1)
		bottom := layoutBlocks(runs[i:], depth+1)
		if len(top) > 1 || len(bottom) > 1 {
			return append(top, bottom...)
		}
	}
	return leaf
}

func columnCut(runs []resume.PDFTextRun) (float64, bool) {
	byX := slices.Clone(runs)
	slices.SortFunc(byX, func(a, b resume.PDFTextRun) int {
		return cmp.Compare(a.X, b.X)
	})
	type gap struct{ x, width float64 }
	var gaps []gap
	end := byX[0].X
	for i, run := range byX {
		width := run.X - end
		if width > wordGap && i >= minColumnRows && len(byX)-i >= minColumnRows {
			gaps = append(gaps, gap{end + width/2, width})
		}
		end = max(end, run.X+run.Width)
	}
	slices.SortStableFunc(gaps, func(a, b gap) int { return cmp.Compare(b.width, a.width) })
	var left, right []float64
	for _, g := range gaps {
		left, right = left[:0], right[:0]
		for _, run := range runs {
			if run.X < g.x {
				left = appendBaseline(left, run.Y)
			} else {
				right = appendBaseline(right, run.Y)
			}
		}
		if independentColumns(left, right) {
			return g.x, true
		}
	}
	return 0, false
}

func appendBaseline(rows []float64, y float64) []float64 {
	if len(rows) == 0 || y-rows[len(rows)-1] > lineTolerance {
		return append(rows, y)
	}
	return rows
}

func independentColumns(left, right []float64) bool {
	shorter := min(len(left), len(right))
	if shorter < minColumnRows || left[0] > right[len(right)-1] || right[0] > left[len(left)-1] {
		return false
	}
	// 标签、日期往往只占部分行，按较短的一侧计数。每条基线最多配对一次。
	matches := 0
	for i, j := 0, 0; i < len(left) && j < len(right); {
		switch {
		case left[i] < right[j]-lineTolerance:
			i++
		case right[j] < left[i]-lineTolerance:
			j++
		default:
			matches++
			i++
			j++
		}
	}
	return 2*matches < shorter
}

func horizontalCut(runs []resume.PDFTextRun) int {
	// PDF.js 的 Y 是从页顶起算的基线。大字号可能伸进上一行的间隙。
	top := runs[len(runs)-1].Y - runs[len(runs)-1].Height
	largest := float64(lineTolerance)
	cut, first, last := 0, 0, 0
	for i := len(runs) - 1; i > 0; i-- {
		prev := runs[i-1]
		gap := top - prev.Y
		if gap > lineTolerance {
			first = i
			if last == 0 {
				last = i
			}
			if gap > largest {
				largest, cut = gap, i
			}
		}
		top = min(top, prev.Y-prev.Height)
	}
	// 页眉或页脚可能贴近正文；若移开它就能读完两栏，保留栏内较大的段间距。
	if first != cut && spansColumns(runs[:first], runs[first:]) {
		return first
	}
	if last != cut && spansColumns(runs[last:], runs[:last]) {
		return last
	}
	return cut
}

func spansColumns(edge, body []resume.PDFTextRun) bool {
	if len(body) < 2*minColumnRows {
		return false
	}
	x, ok := columnCut(body)
	return ok && slices.ContainsFunc(edge, func(run resume.PDFTextRun) bool {
		return run.X < x && x < run.X+run.Width
	})
}

func writeLines(text *strings.Builder, runs []resume.PDFTextRun) {
	for len(runs) > 0 {
		end := 1
		for end < len(runs) && runs[end].Y-runs[0].Y <= lineTolerance {
			end++
		}
		line := runs[:end]
		slices.SortStableFunc(line, func(a, b resume.PDFTextRun) int {
			return cmp.Compare(a.X, b.X)
		})
		for i, run := range line {
			if i > 0 && run.X-line[i-1].X-line[i-1].Width > wordGap {
				text.WriteByte(' ')
			}
			text.WriteString(run.Text)
		}
		runs = runs[end:]
		if len(runs) > 0 {
			text.WriteByte('\n')
		}
	}
}
