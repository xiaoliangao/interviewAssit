package llm

import (
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"
)

var errUnclosedPlaceholder = errors.New("模型输出有未闭合的占位符")

type sentenceBuffer struct {
	pending           string
	scanned           int
	insidePlaceholder bool
	publish           func(string) error
}

func (buffer *sentenceBuffer) push(delta string, final bool) error {
	buffer.pending += delta
	start := 0
	for buffer.scanned < len(buffer.pending) {
		remaining := buffer.pending[buffer.scanned:]
		if !utf8.FullRuneInString(remaining) {
			break
		}
		char, size := utf8.DecodeRuneInString(remaining)
		end := buffer.scanned + size
		if char == '.' && !utf8.FullRuneInString(buffer.pending[end:]) && !final && !buffer.insidePlaceholder {
			break
		}
		buffer.scanned = end
		switch char {
		case '⟦':
			buffer.insidePlaceholder = true
		case '⟧':
			buffer.insidePlaceholder = false
		}
		if !buffer.insidePlaceholder && sentenceEnd(char, buffer.pending[end:]) {
			if err := buffer.emit(buffer.pending[start:end]); err != nil {
				return err
			}
			start = end
		}
	}
	buffer.pending = buffer.pending[start:]
	buffer.scanned -= start
	if final {
		if buffer.insidePlaceholder || !utf8.ValidString(buffer.pending) {
			return errUnclosedPlaceholder
		}
		return buffer.emit(buffer.pending)
	}
	return nil
}

func (buffer *sentenceBuffer) emit(text string) error {
	if strings.TrimSpace(text) == "" {
		return nil
	}
	return buffer.publish(text)
}

func sentenceEnd(char rune, after string) bool {
	switch char {
	case '。', '！', '？', '!', '?', '\n':
		return true
	case '.':
		next, _ := utf8.DecodeRuneInString(after)
		// 邮箱和小数的句点后没有空白。中文接句时可以省略空白。
		return after == "" || unicode.IsSpace(next) || unicode.Is(unicode.Han, next)
	}
	return false
}
