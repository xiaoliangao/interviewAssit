package transcribe

import (
	"cmp"
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

type sentence struct {
	Begin   int64  `json:"begin_time"`
	Text    string `json:"text"`
	Speaker *int   `json:"speaker_id"`
}

type channel struct {
	ID        int        `json:"channel_id"`
	Text      string     `json:"text"`
	Sentences []sentence `json:"sentences"`
}

type transcript struct {
	Properties struct {
		Channels []int `json:"channels"`
	} `json:"properties"`
	Channels []channel `json:"transcripts"`
}

func (t transcript) text() (string, error) {
	type line struct {
		begin       int64
		label, text string
	}
	var lines []line
	seen := make(map[int]bool)
	for _, ch := range t.Channels {
		seen[ch.ID] = true
		sentences := ch.Sentences
		if len(sentences) == 0 && ch.Text != "" {
			if len(t.Channels) > 1 {
				return "", errors.New("多声道转写缺少时间戳，无法还原发言顺序")
			}
			sentences = []sentence{{Text: ch.Text}}
		}
		for _, s := range sentences {
			text := strings.TrimSpace(s.Text)
			if text == "" {
				continue
			}
			label := "说话人未区分"
			if len(t.Channels) > 1 {
				label = fmt.Sprintf("声道 %d", ch.ID+1)
			} else if s.Speaker != nil && *s.Speaker >= 0 {
				label = fmt.Sprintf("说话人 %d", *s.Speaker+1)
			}
			lines = append(lines, line{s.Begin, label, text})
		}
	}
	for _, id := range t.Properties.Channels {
		if !seen[id] {
			return "", errors.New("录音含有未转写的声道，请导出为单声道后重新导入")
		}
	}
	if len(lines) == 0 {
		return "", errors.New("录音中未识别到发言")
	}
	slices.SortStableFunc(lines, func(a, b line) int { return cmp.Compare(a.begin, b.begin) })
	var out strings.Builder
	var lastLabel string
	var lastRune rune
	for _, l := range lines {
		if lastLabel != l.label {
			if out.Len() > 0 {
				out.WriteByte('\n')
			}
			out.WriteString(l.label + "：")
			lastLabel = l.label
		} else if first, _ := utf8.DecodeRuneInString(l.text); lastRune < utf8.RuneSelf && first < utf8.RuneSelf && (unicode.IsLetter(first) || unicode.IsDigit(first)) {
			out.WriteByte(' ')
		}
		out.WriteString(l.text)
		lastRune, _ = utf8.DecodeLastRuneInString(l.text)
	}
	return out.String(), nil
}
