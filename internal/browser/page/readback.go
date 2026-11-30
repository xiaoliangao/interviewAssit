package page

import (
	"context"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"cv/internal/browser"

	"golang.org/x/text/unicode/norm"
)

type Match string

const (
	MatchExact      Match = "exact"
	MatchEquivalent Match = "equivalent"
	MatchDifferent  Match = "different"
	MatchEmpty      Match = "empty"
)

type fieldReading struct {
	Method string `json:"method"`
	Value  string `json:"value"`
	Label  string `json:"label"`
}

func (t *Tools) ReadBack(ctx context.Context, p browser.Page, ref ElemRef, v ValueRef) (Match, error) {
	if err := t.wait(ctx, p); err != nil {
		return "", err
	}
	value, err := t.value(ctx, v)
	if err != nil {
		return "", err
	}
	frame, result, err := t.inspect(ctx, p, ref, false)
	if err != nil {
		return "", err
	}
	if !result.Exists {
		return "", ErrUnavailable
	}
	var reading fieldReading
	if err := t.run(ctx, p, frame, "read", struct {
		Ref ElemRef `json:"ref"`
	}{ref}, &reading); err != nil {
		return "", err
	}
	if reading.Method == "" {
		return "", ErrUnsupported
	}
	return compare(v.Key, value, reading), nil
}

func noSpaces(value string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) {
			return -1
		}
		return r
	}, norm.NFKC.String(value))
}

var (
	dateParts    = regexp.MustCompile(`^([0-9]{4})(?:[-/.年])([0-9]{1,2})(?:(?:[-/.月])([0-9]{1,2})日?)?月?$`)
	compactDate  = regexp.MustCompile(`^([0-9]{4})([0-9]{2})([0-9]{2})$`)
	monthOnly    = regexp.MustCompile(`^[0-9]{4}(?:[-/.年])[0-9]{1,2}月?$`)
	phoneKey     = regexp.MustCompile(`(?i)(?:^|[._-])(?:mobile|phone|telephone|tel)(?:$|[._-])`)
	phonePattern = regexp.MustCompile(`^\+?[0-9]{7,18}$`)
)

func dateFormats(value string) (date, month string) {
	text := noSpaces(value)
	parts := dateParts.FindStringSubmatch(text)
	if parts == nil {
		parts = compactDate.FindStringSubmatch(text)
	}
	if parts == nil {
		return "", ""
	}
	year, _ := strconv.Atoi(parts[1])
	m, _ := strconv.Atoi(parts[2])
	if year < 1 || m < 1 || m > 12 {
		return "", ""
	}
	month = time.Date(year, time.Month(m), 1, 0, 0, 0, 0, time.UTC).Format("2006-01")
	if parts[3] == "" {
		return "", month
	}
	d, _ := strconv.Atoi(parts[3])
	candidate := time.Date(year, time.Month(m), d, 0, 0, 0, 0, time.UTC)
	if candidate.Day() != d || int(candidate.Month()) != m {
		return "", ""
	}
	return candidate.Format("2006-01-02"), month
}

func compare(key, expected string, reading fieldReading) Match {
	if strings.TrimSpace(reading.Value) == "" && strings.TrimSpace(reading.Label) == "" {
		return MatchEmpty
	}
	if expected == reading.Value || reading.Label != "" && expected == reading.Label {
		return MatchExact
	}
	if reading.Method == "checkbox" {
		switch strings.ToLower(noSpaces(expected)) {
		case "yes", "是", "1":
			return compare(key, "true", reading).asEquivalent()
		case "no", "否", "0":
			return compare(key, "false", reading).asEquivalent()
		}
	}
	for _, actual := range []string{reading.Value, reading.Label} {
		if actual == "" || expected == "" {
			continue
		}
		if noSpaces(expected) == noSpaces(actual) {
			return MatchEquivalent
		}
		wantDate, wantMonth := dateFormats(expected)
		gotDate, gotMonth := dateFormats(actual)
		if wantDate != "" && wantDate == gotDate ||
			wantMonth != "" && wantMonth == gotMonth && (reading.Method == "month" && wantDate == "" ||
				monthOnly.MatchString(noSpaces(expected)) && monthOnly.MatchString(noSpaces(actual))) {
			return MatchEquivalent
		}
		if phoneKey.MatchString(key) {
			wantPhone, gotPhone := phoneNumber(expected), phoneNumber(actual)
			if wantPhone != "" && wantPhone == gotPhone {
				return MatchEquivalent
			}
		}
	}
	return MatchDifferent
}

func (m Match) asEquivalent() Match {
	if m == MatchExact {
		return MatchEquivalent
	}
	return m
}

func phoneNumber(value string) string {
	text := strings.Map(func(r rune) rune {
		if strings.ContainsRune("().-‐‑‒–—−", r) {
			return -1
		}
		return r
	}, noSpaces(value))
	if !phonePattern.MatchString(text) {
		return ""
	}
	return text
}
