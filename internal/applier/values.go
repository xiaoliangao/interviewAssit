package applier

import (
	"context"
	"database/sql"
	"fmt"
	"regexp"
	"slices"
	"strings"

	"cv/internal/apply"
	"cv/internal/browser/page"
	"cv/internal/jobs"
	"cv/internal/llm/redact"
	"cv/internal/store/sqlitegen"
)

var localKey = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z_][A-Za-z0-9_-]*|\[(?:0|[1-9][0-9]*)\])*$`)

type localValues struct {
	items    map[string]string
	refs     map[string]string
	labels   map[string]string
	local    map[string]string
	replacer *strings.Replacer
	referral string
}

func (v localValues) Values(context.Context) (map[string]string, error) { return v.local, nil }

func (v localValues) forSnapshot() localValues {
	switch value := v.items["decision.accept_adjust"]; value {
	case "是", "否":
		// 这两个固定选项是字段术语的一部分，例如「是否接受调剂」。
		// 页面脚本已去除控件选项和当前值，不能把固定标签一起遮住。
		values := make(map[string]string, len(v.local))
		for key, text := range v.local {
			if key != v.refs["decision.accept_adjust"] {
				values[key] = text
			}
		}
		v.local = values
	}
	return v
}

func (v localValues) ref(key string) page.ValueRef { return page.ValueRef{Key: v.refs[key]} }

func (v localValues) keys() []string {
	out := make([]string, 0, len(v.items))
	for key := range v.items {
		out = append(out, key)
	}
	slices.Sort(out)
	return out
}

func (v localValues) mask(text string) string {
	if v.replacer != nil {
		text = v.replacer.Replace(text)
	}
	return redact.MaskForLog(text)
}

func (v localValues) canFill(name, key string) bool {
	if key == "" || v.items[key] == "" {
		return false
	}
	if required := decisionKey(name); required != "" {
		return key == required
	}
	if referralText.MatchString(name) {
		return key == v.referral
	}
	if strings.HasPrefix(key, "decision.") || strings.HasPrefix(key, "referral:") {
		return false
	}
	if strings.HasPrefix(key, "narrative:") {
		return sameLabel(name, v.labels[key])
	}
	return !narrativeText.MatchString(name)
}

func (s *Service) sources(ctx context.Context, app apply.Application, job jobs.JobView) (localValues, error) {
	v := localValues{items: make(map[string]string), refs: make(map[string]string), labels: make(map[string]string), local: make(map[string]string)}
	base, err := s.deps.Values.Values(ctx)
	if err != nil {
		return v, err
	}
	for key, value := range base {
		if len(key) <= 128 && localKey.MatchString(key) && !strings.HasPrefix(key, "decision.") && !strings.HasPrefix(key, "applier_local.") && value != "" {
			v.items[key] = value
		}
	}
	if s.deps.Rules != nil && job.CompanyID > 0 {
		v.referral, err = s.deps.Rules.ReferralKey(ctx, job.CompanyID)
		if err != nil {
			return v, err
		}
	}
	if s.deps.Presets != nil {
		source := s.deps.Presets.FillValues(app.TargetID, job.CompanyID)
		if source != nil {
			presets, err := source.Values(ctx)
			if err != nil {
				return v, err
			}
			for _, key := range []string{"decision.salary", "decision.accept_adjust", v.referral} {
				if key != "" && presets[key] != "" {
					v.items[key] = presets[key]
				}
			}
		}
	}
	err = s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		items, err := sqlitegen.New(tx).ApplierApprovedNarratives(ctx, app.ID)
		if err != nil {
			return err
		}
		for _, item := range items {
			key := fmt.Sprintf("narrative:%d", item.ID)
			v.items[key], v.labels[key] = item.Text, item.Label
		}
		return nil
	})
	if err != nil {
		return v, err
	}
	var localText []string
	for index, key := range v.keys() {
		ref := key
		if !localKey.MatchString(key) {
			ref = fmt.Sprintf("applier_local.field_%d", index)
		}
		v.refs[key], v.local[ref] = ref, v.items[key]
		localText = append(localText, v.items[key])
	}
	slices.SortFunc(localText, func(a, b string) int { return len(b) - len(a) })
	args := make([]string, 0, 2*len(localText))
	for _, value := range localText {
		if len([]rune(value)) >= 2 {
			args = append(args, value, "[登记资料]")
		}
	}
	if len(args) > 0 {
		v.replacer = strings.NewReplacer(args...)
	}
	return v, nil
}

type runPDF struct {
	resumes apply.Resumes
	id      int64
	cache   *apply.ResumeFile
}

func (f runPDF) File(ctx context.Context, id int64) (string, []byte, error) {
	if id != f.id {
		return "", nil, page.ErrFileRef
	}
	if f.cache.VersionID == id && len(f.cache.PDF) > 0 {
		return "resume.pdf", f.cache.PDF, nil
	}
	pdf, err := f.resumes.Final(ctx, id)
	if err == nil {
		*f.cache = pdf
	}
	return "resume.pdf", pdf.PDF, err
}
