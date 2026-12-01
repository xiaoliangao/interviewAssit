package codescan

import (
	"slices"
	"strings"
	"testing"
)

func TestRedact(t *testing.T) {
	pat := "ghp_" + "QmN7kw4TfZB2eRUd5WjKS9pVn6XD3aLyhx86"
	fine := "github_pat_" + strings.Repeat("q7kM6vXj3f", 8) + "aZ"
	aws := "AKIA" + "Q7JX5KL2NR3CV6P4"
	jwt := "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VybmFtZSIsImRlbW8iOnRydWV9.zYX7yUQ0v3ja4bX82P18"
	private := "-----BEGIN EC PRIVATE KEY-----\n" + strings.Repeat("Z2ouTD7kVb3x", 6) + "\n-----END EC PRIVATE KEY-----"
	shortPrivate := "-----BEGIN PRIVATE KEY-----\nZ2ouTD7kVb3x\n-----END PRIVATE KEY-----"
	password := "K7rZ5vG8pQ2M"
	apiKey := "b6WH3rY5Xj8K"
	sonar := "sqa_" + strings.Repeat("C7whKq2Qjt", 4)
	azureFirst := "t7p3Q~" + "K4Dfj2aHR6qZ5cBM1kvP2neF7uVj3xCw"
	azureSecond := "f4v2Q~" + "G7Zx9AevR6dW2ljT3JuB3KbN8Pw0DypL"
	for _, tt := range []struct {
		name, path, input, want string
		hits                    []Hit
	}{
		{
			name:  "GitHub tokens and AWS on one line",
			input: `token = "` + pat + `"; second = "` + fine + `"; third = "` + aws + `"`,
			want:  `token = "[密钥:github-pat]"; second = "[密钥:github-fine-grained-pat]"; third = "[密钥:aws-access-token]"`,
			hits:  []Hit{{Rule: "github-pat", Line: 1}, {Rule: "github-fine-grained-pat", Line: 1}, {Rule: "aws-access-token", Line: 1}},
		},
		{
			name:  "two values share a boundary",
			input: azureFirst + " " + azureSecond,
			want:  "[密钥:azure-ad-client-secret] [密钥:azure-ad-client-secret]",
			hits:  []Hit{{Rule: "azure-ad-client-secret", Line: 1}, {Rule: "azure-ad-client-secret", Line: 1}},
		},
		{
			name:  "JWT and multiline private key",
			input: "JWT: " + jwt + "\nkey:\n" + private + "\nend",
			want:  "JWT: [密钥:jwt]\nkey:\n[密钥:private-key]\nend",
			hits:  []Hit{{Rule: "jwt", Line: 1}, {Rule: "private-key", Line: 3}},
		},
		{
			name:  "short private key",
			input: shortPrivate,
			want:  "[密钥:private-key]",
			hits:  []Hit{{Rule: "private-key", Line: 1}},
		},
		{
			name:  "literal password, API key and literal copy",
			input: "config:\npassword = \"" + password + "\"; api_key: " + apiKey + "\nduplicate " + password,
			want:  "config:\npassword = \"[密钥:generic-api-key]\"; api_key: [密钥:generic-api-key]\nduplicate [密钥:generic-api-key]",
			hits:  []Hit{{Rule: genericRule, Line: 2}, {Rule: genericRule, Line: 2}},
		},
		{
			name:  "explicit capture group",
			input: "sonar.token = " + sonar,
			want:  "sonar.token = [密钥:sonar-api-token]",
			hits:  []Hit{{Rule: "sonar-api-token", Line: 1}},
		},
		{
			name:  "repository inline comment does not allowlist",
			input: pat + " // gitleaks:allow",
			want:  "[密钥:github-pat] // gitleaks:allow",
			hits:  []Hit{{Rule: "github-pat", Line: 1}},
		},
		{
			name:  "ordinary code, UUID, hash and environment lookup",
			input: `password = os.Getenv("X"); id := "a6249e65-de62-495f-a671-9df2e6be9275"; rev := "f32fb61b8707dbdd561d99cb7ebb5e92d1a5485d"`,
		},
		{name: "low entropy", input: "ghp_" + strings.Repeat("Z", 36)},
		{name: "global path allowlist", path: "project/go.mod", input: pat},
		{name: "rule path allowlist", path: "@octokit/auth-token/README.md", input: pat},
		{name: "global stopword allowlist", input: "ghp_abcdefghijklmnopqrstuvwxyz0123456789"},
		{name: "rule regex allowlist", input: "AKIA" + "Q7JX5KL2NEXAMPLE"},
		{name: "rule path and line allowlist", path: "main.bb", input: `LICENSE_KEY = "` + password + `"`},
		{
			name: "path and line allowlist needs both",
			path: "main.txt", input: `LICENSE_KEY = "` + password + `"`,
			want: `LICENSE_KEY = "[密钥:generic-api-key]"`, hits: []Hit{{Rule: genericRule, Line: 1}},
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			if tt.want == "" {
				tt.want = tt.input
			}
			got, hits := Redact(tt.path, tt.input)
			if got != tt.want || !slices.Equal(hits, tt.hits) {
				t.Errorf("Redact() = %q, %+v, want %q, %+v", got, hits, tt.want, tt.hits)
			}
		})
	}
}

func TestEmbeddedRules(t *testing.T) {
	rules, err := loadSecretRules()
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(rules.skipped, []string{"pkcs12-file"}) {
		t.Errorf("skipped rules and allowlists = %q", rules.skipped)
	}
}
