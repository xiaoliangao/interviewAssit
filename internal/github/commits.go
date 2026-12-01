package github

import (
	"context"
	"fmt"
	"strings"
	"time"
)

type Contribution struct {
	Own    int      `json:"own"`
	Total  int      `json:"total"`
	Ratio  *float64 `json:"ratio"`
	Period string   `json:"period"`
	Capped bool     `json:"capped"`
}

func normalizeEmail(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

func authorEmails(who account, other []string) map[string]bool {
	emails := make(map[string]bool)
	for _, email := range other {
		if email := normalizeEmail(email); email != "" {
			emails[email] = true
		}
	}
	if who.Login != "" {
		email := normalizeEmail(who.Login) + "@users.noreply.github.com"
		emails[email] = true
		if who.ID > 0 {
			emails[fmt.Sprintf("%d+%s", who.ID, email)] = true
		}
	}
	return emails
}

func ownCommit(c commit, who account, emails map[string]bool) bool {
	return who.Login != "" && strings.EqualFold(strings.TrimSpace(c.Login), who.Login) || emails[normalizeEmail(c.Email)]
}

func (s *Service) contributions(ctx context.Context, who account, data snapshot) (Contribution, error) {
	stats := Contribution{Total: len(data.Commits), Capped: data.CommitsCapped}
	if stats.Total == 0 {
		return stats, nil
	}
	var emails []string
	if err := s.setting(ctx, SettingCommitEmails, &emails); err != nil {
		return stats, err
	}
	if s.deps.Profile != nil {
		email, err := s.deps.Profile.RevealRegistry(ctx, "profile.email")
		if err != nil {
			return stats, err
		}
		emails = append(emails, email)
	}
	matches := authorEmails(who, emails)
	var first, last time.Time
	for _, c := range data.Commits {
		if !ownCommit(c, who, matches) {
			continue
		}
		stats.Own++
		if c.At.IsZero() {
			continue
		}
		if first.IsZero() || c.At.Before(first) {
			first = c.At
		}
		if c.At.After(last) {
			last = c.At
		}
	}
	ratio := float64(stats.Own) / float64(stats.Total)
	stats.Ratio = &ratio
	if !first.IsZero() {
		stats.Period = first.Format("2006.01") + "–" + last.Format("2006.01")
	}
	return stats, nil
}
