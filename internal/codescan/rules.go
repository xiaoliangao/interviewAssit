package codescan

import (
	_ "embed"
	"regexp"
	"strings"
	"sync"

	"github.com/pelletier/go-toml/v2"
)

//go:embed gitleaks.toml
var defaultRules []byte

type ruleConfig struct {
	Rules      []ruleSpec      `toml:"rules"`
	Allowlist  *allowlistSpec  `toml:"allowlist"`
	Allowlists []allowlistSpec `toml:"allowlists"`
}

type ruleSpec struct {
	ID          string          `toml:"id"`
	Regex       string          `toml:"regex"`
	Path        string          `toml:"path"`
	SecretGroup int             `toml:"secretGroup"`
	Entropy     float64         `toml:"entropy"`
	Keywords    []string        `toml:"keywords"`
	Allowlists  []allowlistSpec `toml:"allowlists"`
}

type allowlistSpec struct {
	Condition string   `toml:"condition"`
	Target    string   `toml:"regexTarget"`
	Regexes   []string `toml:"regexes"`
	Paths     []string `toml:"paths"`
	Stopwords []string `toml:"stopwords"`
}

type secretRules struct {
	rules      []secretRule
	allowlists []secretAllowlist
	skipped    []string
}

type secretRule struct {
	id          string
	regex       *regexp.Regexp
	path        *regexp.Regexp
	secretGroup int
	entropy     float64
	keywords    []string
	allowlists  []secretAllowlist
}

type secretAllowlist struct {
	all       bool
	target    string
	regexes   []*regexp.Regexp
	paths     []*regexp.Regexp
	stopwords []string
}

var loadSecretRules = sync.OnceValues(compileSecretRules)

func compileSecretRules() (secretRules, error) {
	var config ruleConfig
	if err := toml.Unmarshal(defaultRules, &config); err != nil {
		return secretRules{}, err
	}
	var compiled secretRules
	if config.Allowlist != nil {
		config.Allowlists = append(config.Allowlists, *config.Allowlist)
	}
	compiled.allowlists = compiled.compileAllowlists("global", config.Allowlists)
	for _, spec := range config.Rules {
		pattern, err := regexp.Compile(spec.Regex)
		if spec.Regex == "" || err != nil || spec.SecretGroup > pattern.NumSubexp() {
			compiled.skipped = append(compiled.skipped, spec.ID)
			continue
		}
		rule := secretRule{id: spec.ID, regex: pattern, secretGroup: spec.SecretGroup, entropy: spec.Entropy}
		if spec.Path != "" {
			rule.path, err = regexp.Compile(spec.Path)
			if err != nil {
				compiled.skipped = append(compiled.skipped, spec.ID)
				continue
			}
		}
		for _, word := range spec.Keywords {
			rule.keywords = append(rule.keywords, strings.ToLower(word))
		}
		rule.allowlists = compiled.compileAllowlists(spec.ID, spec.Allowlists)
		compiled.rules = append(compiled.rules, rule)
		if spec.ID == "private-key" {
			// 短私钥块也需要隐藏，并且要保留完整的起止边界。
			rule.regex = regexp.MustCompile(`(?i)-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----`)
			compiled.rules = append(compiled.rules, rule)
		}
	}
	return compiled, nil
}

func (c *secretRules) compileAllowlists(owner string, specs []allowlistSpec) []secretAllowlist {
	var compiled []secretAllowlist
	for _, spec := range specs {
		paths, pathErr := compilePatterns(spec.Paths)
		regexes, regexErr := compilePatterns(spec.Regexes)
		if pathErr != nil || regexErr != nil {
			c.skipped = append(c.skipped, owner+" allowlist")
			continue
		}
		allowlist := secretAllowlist{
			all: strings.EqualFold(spec.Condition, "AND"), target: spec.Target, paths: paths, regexes: regexes,
		}
		for _, word := range spec.Stopwords {
			allowlist.stopwords = append(allowlist.stopwords, strings.ToLower(word))
		}
		compiled = append(compiled, allowlist)
	}
	return compiled
}

func compilePatterns(patterns []string) ([]*regexp.Regexp, error) {
	compiled := make([]*regexp.Regexp, 0, len(patterns))
	for _, pattern := range patterns {
		re, err := regexp.Compile(pattern)
		if err != nil {
			return nil, err
		}
		compiled = append(compiled, re)
	}
	return compiled, nil
}

func matchesAny(patterns []*regexp.Regexp, text string) bool {
	for _, pattern := range patterns {
		if pattern.MatchString(text) {
			return true
		}
	}
	return false
}

func containsAny(words []string, text string) bool {
	for _, word := range words {
		if strings.Contains(text, word) {
			return true
		}
	}
	return false
}
