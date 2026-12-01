package gates

import (
	"runtime"
	"sort"
	"strings"
	"unicode"

	"cv/internal/resume"
)

type PDFIssue struct {
	Code              string `json:"code"`
	Field             string `json:"field,omitempty"`
	ItemID            string `json:"itemId,omitempty"`
	MissingCharacters string `json:"missingCharacters,omitempty"`
}

type PDFVerdict struct {
	Allowed bool       `json:"allowed"`
	Issues  []PDFIssue `json:"issues"`
}

func CheckPDF(document resume.Resume, result resume.Result, targetPages int) PDFVerdict {
	var issues []PDFIssue
	readback := result.Readback
	if len(readback.Pages) == 0 || targetPages < 1 || len(readback.Pages) > targetPages {
		issues = append(issues, PDFIssue{Code: "pages"})
	}
	if !readback.FontsEmbedded || len(readback.Fonts) == 0 {
		issues = append(issues, PDFIssue{Code: "font-embedding"})
	}
	for _, font := range readback.Fonts {
		if !font.Embedded && readback.FontsEmbedded {
			issues = append(issues, PDFIssue{Code: "font-embedding"})
		}
		if !allowedFont(font.Name) {
			issues = append(issues, PDFIssue{Code: "font-face", Field: font.Name})
		}
	}

	var extracted strings.Builder
	for _, page := range readback.Pages {
		extracted.WriteString(page.Text)
	}
	text := withoutWhitespace(extracted.String())
	if strings.ContainsAny(text, "\uFFFD\x00") {
		issues = append(issues, PDFIssue{Code: "garbled-text"})
	}
	if len(readback.MissingGlyphs) > 0 || reportsMissingGlyph(result.Diagnostics) {
		issues = append(issues, PDFIssue{Code: "missing-glyph"})
	}
	glyphs := []rune(strings.Join(readback.MissingGlyphs, ""))

	for _, field := range []struct{ path, value string }{
		{"name", document.Name}, {"phone", document.Phone}, {"email", document.Email},
	} {
		if withoutWhitespace(resume.CleanText(field.value)) == "" {
			issues = append(issues, PDFIssue{Code: "required-field", Field: field.path})
		}
	}

	fields := document.Fields()
	// 先核对长字段并占用匹配字符，避免用项目中的 Go 代替技能栏中的 Go。
	sort.SliceStable(fields, func(i, j int) bool {
		return len(withoutWhitespace(fields[i].Text)) > len(withoutWhitespace(fields[j].Text))
	})
	remaining := strings.NewReplacer("\uFFFD", "", "\x00", "").Replace(text)
	for _, field := range fields {
		want := withoutWhitespace(field.Text)
		var missing strings.Builder
		for _, glyph := range glyphs {
			if strings.ContainsRune(want, glyph) && !strings.ContainsRune(missing.String(), glyph) {
				missing.WriteRune(glyph)
			}
		}
		at := strings.Index(remaining, want)
		if at >= 0 {
			remaining = remaining[:at] + strings.Repeat("\x00", len(want)) + remaining[at+len(want):]
			if missing.Len() == 0 {
				continue
			}
		} else if missing.Len() == 0 {
			missing.WriteString(lostCharacters(remaining, want))
		}

		issues = append(issues, PDFIssue{
			Code: "field-readback", Field: field.Path, ItemID: field.ItemID,
			MissingCharacters: missing.String(),
		})
	}
	return PDFVerdict{Allowed: len(issues) == 0, Issues: issues}
}

func withoutWhitespace(text string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) {
			return -1
		}
		return r
	}, text)
}

func reportsMissingGlyph(diagnostics string) bool {
	lower := strings.ToLower(diagnostics)
	return strings.Contains(lower, "missing glyph") || strings.Contains(lower, "no glyph")
}

func allowedFont(name string) bool {
	if len(name) > 7 && name[6] == '+' {
		name = name[7:]
	}
	switch name {
	case "STSongti-SC-Regular", "STSongti-SC-Bold",
		"HiraginoSansGB-W3", "HiraginoSansGB-W6",
		"TimesNewRomanPSMT", "TimesNewRomanPS-BoldMT", "TimesNewRomanPS-ItalicMT",
		"Menlo-Regular":
		return true
	}
	if runtime.GOOS == "windows" {
		switch name {
		case "SimSun", "SimHei", "MicrosoftYaHei", "MicrosoftYaHeiUI", "Consolas":
			return true
		}
	}
	return false
}

// 在可定位的字段中找被跳过的字。字段整段丢失时，回报其中从 PDF 全文消失的字。
func lostCharacters(text, field string) string {
	wanted, actual := []rune(field), []rune(text)
	limit := max(1, len(wanted)/3)
	var closest []rune
	for start, letter := range actual {
		if letter == 0 {
			continue
		}
		prefix := min(len(wanted), limit+1)
		if !strings.ContainsRune(string(wanted[:prefix]), letter) {
			continue
		}
		cursor := start
		var skipped []rune
		for _, want := range wanted {
			if cursor < len(actual) && want == actual[cursor] {
				cursor++
			} else {
				skipped = append(skipped, want)
				if len(skipped) > limit {
					break
				}
			}
		}
		if len(skipped) > 0 && len(skipped) <= limit && cursor > start && (closest == nil || len(skipped) < len(closest)) {
			closest = skipped
			if len(closest) == 1 {
				break
			}
		}
	}
	if closest != nil {
		return string(closest)
	}

	var absent strings.Builder
	for _, r := range wanted {
		if !strings.ContainsRune(text, r) && !strings.ContainsRune(absent.String(), r) {
			absent.WriteRune(r)
		}
	}
	return absent.String()
}
