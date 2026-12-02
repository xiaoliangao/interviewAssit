package outreach

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"cv/internal/apply"
	"cv/internal/gates"
	"cv/internal/jobs"
	"cv/internal/profile"
	"cv/internal/store/sqlitegen"
)

type greetingClaims struct {
	jobType  string
	identity apply.GreetingIdentity
	claims   []apply.SourceClaim
}

// 新稿在同一读事务中选择候选要点；复核沿用当时的范围，并剔除已撤回的要点。
func (s *Service) readClaims(ctx context.Context, tx *sql.Tx, d *savedDraft, newJD *string) (greetingClaims, error) {
	var result greetingClaims
	q := sqlitegen.New(tx)
	target, err := q.ProfileTarget(ctx, d.TargetID)
	if err != nil {
		return result, err
	}
	result.jobType = target.JobType
	var education map[string]string
	if s.deps.Registry != nil {
		education, err = s.deps.Registry.EducationTx(ctx, tx)
		if err != nil {
			return result, err
		}
	}
	result.identity, err = greetingIdentity(education, target)
	if err != nil {
		return result, err
	}
	rows, err := q.ProfileClaims(ctx)
	if err != nil {
		return result, err
	}
	available := make(map[string]apply.SourceClaim, len(rows))
	for _, row := range rows {
		if strings.TrimSpace(row.Text) != "" {
			available[row.Code] = apply.SourceClaim{Code: row.Code, Text: row.Text, Involvement: profile.Involvement(row.Involvement.String)}
		}
	}
	codes := d.CandidateClaimCodes
	legacy := newJD == nil && d.ClaimSource == ""
	if newJD != nil || legacy {
		codes, d.ClaimSource, err = claimCodes(ctx, q, d, rows, available)
		if err != nil {
			return result, err
		}
		if newJD != nil {
			prioritizeGreetingClaims(codes, available, gates.GreetingDuties(*newJD))
		}
		if d.ClaimSource == "confirmed" {
			codes = codes[:min(15, len(codes))]
		}
		d.CandidateClaimCodes = slices.Clone(codes)
		if legacy && len(d.ClaimCodes) > 0 {
			d.ClaimSource = "legacy"
		}
	}
	for _, code := range codes {
		if claim, ok := available[code]; ok {
			result.claims = append(result.claims, claim)
		}
	}
	// v1 草稿只有候选范围，复核时从正文恢复引用，避免整池数字被当成依据。
	if legacy {
		d.ClaimCodes = result.matchingCodes(d.Text)
	}
	return result, nil
}

var degreeNames = [][]string{
	{"高中", "中专", "职高", "high school"}, {"大专", "专科", "高职", "大学专科", "associate"},
	{"本科", "大学本科", "学士", "bachelor", "bachelor's"}, {"硕士", "硕士研究生", "master", "master's"},
	{"博士", "博士研究生", "phd", "ph.d."},
}
var endYear = regexp.MustCompile(`(?:^|[^0-9])((?:19|20)[0-9]{2})(?:[^0-9]|$)`)

func greetingIdentity(education map[string]string, target sqlitegen.Target) (apply.GreetingIdentity, error) {
	var id, prefs apply.GreetingIdentity
	if err := json.Unmarshal([]byte(target.Prefs), &prefs); err != nil {
		return id, err
	}
	switch profile.JobType(target.JobType) {
	case profile.Intern:
		id.DaysPerWeek, id.InternMonths, id.StartDate = prefs.DaysPerWeek, prefs.InternMonths, prefs.StartDate
	case profile.Campus:
		id.GraduationYear = prefs.GraduationYear
	}
	bestRank, bestYear := -1, 0
	for index := 0; index < 10; index++ {
		prefix := fmt.Sprintf("edu[%d].", index)
		degree, major := strings.TrimSpace(education[prefix+"degree"]), strings.TrimSpace(education[prefix+"major"])
		year := 0
		if m := endYear.FindStringSubmatch(education[prefix+"end"]); m != nil {
			year, _ = strconv.Atoi(m[1])
		}
		if degree == "" && major == "" && year == 0 {
			continue
		}
		level := strings.ToLower(strings.TrimSpace(strings.TrimSuffix(degree, "在读")))
		rank := slices.IndexFunc(degreeNames, func(names []string) bool { return slices.Contains(names, level) }) + 1
		if rank < bestRank || rank == bestRank && year <= bestYear {
			continue
		}
		bestRank, bestYear = rank, year
		id.Degree, id.Major = degree, major
		if rank >= 3 && !strings.HasSuffix(degree, "在读") {
			id.Degree = degreeNames[rank-1][0]
		}
	}
	if bestYear != 0 {
		id.Cohort = fmt.Sprintf("%02d届", bestYear%100)
	}
	return id, nil
}

func (pool greetingClaims) matchingCodes(text string) []string {
	type match struct {
		code  string
		score int
	}
	var matches []match
	for _, claim := range pool.claims {
		if score := gates.GreetingEvidenceScore(text, claim.Text); score > 0 {
			matches = append(matches, match{claim.Code, score})
		}
	}
	slices.SortStableFunc(matches, func(a, b match) int { return b.score - a.score })
	var codes []string
	for _, match := range matches[:min(2, len(matches))] {
		codes = append(codes, match.code)
	}
	return codes
}

// 先在原有引用范围内找与职责相关的量化成果，再按上限截取。其余要点沿用原顺序。
func prioritizeGreetingClaims(codes []string, available map[string]apply.SourceClaim, duties []string) {
	priority := make(map[string]int)
	for _, code := range codes {
		claim := available[code]
		if gates.GreetingHasResultNumber(claim.Text) {
			for _, duty := range duties {
				priority[code] = max(priority[code], gates.GreetingEvidenceScore(claim.Text, duty))
			}
		}
	}
	slices.SortStableFunc(codes, func(a, b string) int { return priority[b] - priority[a] })
}

func (s *Service) claims(ctx context.Context, d *savedDraft, newJD *string) (greetingClaims, error) {
	var result greetingClaims
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		result, err = s.readClaims(ctx, tx, d, newJD)
		return err
	})
	return result, err
}

func claimCodes(ctx context.Context, q *sqlitegen.Queries, d *savedDraft, rows []sqlitegen.Claim, available map[string]apply.SourceClaim) ([]string, string, error) {
	confirmed := func(codes []string) []string {
		var result []string
		for _, code := range codes {
			if _, ok := available[code]; ok && !slices.Contains(result, code) {
				result = append(result, code)
			}
		}
		return result
	}
	if len(d.ClaimCodes) != 0 {
		if codes := confirmed(d.ClaimCodes); len(codes) > 0 {
			return codes, "requested", nil
		}
	}
	row, err := q.RankLatest(ctx, sqlitegen.RankLatestParams{JobID: d.JobID, TargetID: d.TargetID})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, "", err
	}
	if err == nil && row.CreatedAt > d.JobUpdatedAt {
		var detail jobs.ScoreDetail
		if err := json.Unmarshal([]byte(row.Detail), &detail); err != nil {
			return nil, "", err
		}
		if codes := confirmed(detail.Claims); len(codes) > 0 {
			return codes, "score", nil
		}
	}

	master, err := q.TailorMaster(ctx, d.TargetID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, "", err
	}
	var selection struct {
		Schema    int     `json:"schema"`
		ClaimIDs  []int64 `json:"claim_ids"`
		AllClaims bool    `json:"all_claims"`
	}
	if err == nil {
		if err := json.Unmarshal([]byte(master.Content), &selection); err != nil {
			return nil, "", err
		}
	}
	var codes []string
	if selection.AllClaims || selection.Schema == 0 && len(selection.ClaimIDs) == 0 {
		// 初始母版与旧版空母版都覆盖全部已确认经历。
		for _, claim := range rows {
			codes = append(codes, claim.Code)
		}
	} else {
		byID := make(map[int64]string, len(rows))
		for _, claim := range rows {
			byID[claim.ID] = claim.Code
		}
		for _, id := range selection.ClaimIDs {
			codes = append(codes, byID[id])
		}
	}
	return confirmed(codes), "confirmed", nil
}
