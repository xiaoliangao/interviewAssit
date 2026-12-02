package library

import (
	"context"
	"strings"
	"unicode/utf8"

	"cv/internal/llm"
	"cv/internal/store/sqlitegen"
	"cv/internal/tasks"
)

// 优先在换人或句末断开，连标点都没有的长发言按字符切开。拼接后逐字等于输入。
func splitNote(body string, limit int) []string {
	var chunks []string
	for body != "" {
		part := limitRunes(body, limit)
		if len(part) < len(body) {
			if i := strings.LastIndexByte(part, '\n'); i >= 0 {
				part = part[:i+1]
			} else if i := strings.LastIndexAny(part, "。！？；.!?"); i >= 0 {
				_, width := utf8.DecodeRuneInString(part[i:])
				part = part[:i+width]
			}
		}
		chunks = append(chunks, part)
		body = body[len(part):]
	}
	return chunks
}

func (s *Service) analyzeParts(ctx context.Context, task tasks.Task, app sqlitegen.LibraryApplicationRow, n note, seen []knownQuestion, claims []knownClaim) (extraction, llm.ModelRef, error) {
	if !n.personal {
		return s.analyze(ctx, task, app, limitRunes(n.body, maxNoteRunes), seen, claims)
	}
	var merged extraction
	var model llm.ModelRef
	for _, part := range splitNote(n.body, maxNoteRunes) {
		result, ref, err := s.analyze(ctx, task, app, part, seen, claims)
		if err != nil {
			return extraction{}, llm.ModelRef{}, err
		}
		if merged.Summary == "" {
			merged.Summary = result.Summary
		}
		merged.Questions = append(merged.Questions, result.Questions...)
		merged.Flow = append(merged.Flow, result.Flow...)
		model = ref
	}
	return merged, model, nil
}
