package tailor

import (
	"context"
	"errors"
	"slices"
	"strings"

	"cv/internal/apply"
)

type MarkRef struct {
	LineID string         `json:"line_id"`
	Gate   apply.GateKind `json:"gate"`
	Token  string         `json:"token"`
}

func (s *Service) EditLine(ctx context.Context, versionID int64, lineID, text string) error {
	return s.editLine(ctx, versionID, lineID, func(kind apply.TextKind, line *Line, m materials) error {
		line.Text = strings.TrimSpace(m.safe(text))
		line.Op, line.Status = apply.OpReword, Normal
		if kind == apply.TextResumeLine && len(line.ClaimCodes) > 1 {
			line.Op = apply.OpMerge
		}
		line.Releases = nil
		if line.Text == "" {
			line.Op, line.Status, line.Findings = apply.OpDelete, Deleted, nil
		}
		return nil
	})
}

func (s *Service) ReturnOriginal(ctx context.Context, versionID int64, lineID string) error {
	return s.editLine(ctx, versionID, lineID, func(kind apply.TextKind, line *Line, m materials) error {
		line.Text, line.Releases, line.Findings = line.Original, nil, nil
		if kind != apply.TextResumeLine || line.Original == "" {
			line.Op, line.Status = apply.OpDelete, Deleted
			return nil
		}
		if _, ok := m.claims[line.ID]; !ok {
			return errors.New("原要点已移除，请先同步母版")
		}
		line.ClaimCodes = []string{line.ID}
		line.Op, line.Status = apply.OpKeep, Normal
		return nil
	})
}

func canRelease(f apply.Finding) bool {
	switch f.Gate {
	case apply.GateOverclaim, apply.GateNewNumber, apply.GateNewTech:
		return !f.Hard
	}
	return false
}

func releasable(f apply.Finding, mark MarkRef) bool {
	return canRelease(f) && f.Gate == mark.Gate && f.Token == mark.Token
}

func (s *Service) ReleaseOnce(ctx context.Context, versionID int64, mark MarkRef) error {
	return s.editLine(ctx, versionID, mark.LineID, func(_ apply.TextKind, line *Line, _ materials) error {
		if !slices.ContainsFunc(line.Findings, func(f apply.Finding) bool { return releasable(f, mark) }) {
			return errors.New("找不到可以放行的标记")
		}
		line.Releases = append(line.Releases, apply.Release{Gate: mark.Gate, Token: mark.Token, Scope: apply.ReleaseOnce, ItemID: line.ID})
		return nil
	})
}

type ClaimConfirmation struct {
	Mark      MarkRef `json:"mark"`
	ClaimCode string  `json:"claim_code"`
	Text      string  `json:"text"`
}

func (s *Service) ConfirmClaim(ctx context.Context, versionID int64, confirmation ClaimConfirmation) error {
	return s.editLine(ctx, versionID, confirmation.Mark.LineID, func(kind apply.TextKind, line *Line, m materials) error {
		mark := confirmation.Mark
		if !slices.ContainsFunc(line.Findings, func(f apply.Finding) bool { return releasable(f, mark) }) {
			return errors.New("找不到可以补充要点的标记")
		}
		source, ok := m.claims[confirmation.ClaimCode]
		if !ok || !slices.Contains(line.ClaimCodes, confirmation.ClaimCode) {
			return errors.New("请选择这一行引用的要点")
		}
		text := strings.TrimSpace(confirmation.Text)
		if text == "" {
			return errors.New("请填写补充后的要点")
		}
		source.promptText = m.safe(text)
		source.experienceText = strings.ReplaceAll(source.experienceText, m.safe(source.claim.Text), source.promptText)
		m.claims[confirmation.ClaimCode] = source
		if slices.ContainsFunc(s.check(ctx, *line, kind, m, ""), func(f apply.Finding) bool { return releasable(f, mark) }) {
			return errors.New("补充后的要点仍无法证明这处文字")
		}
		if text != source.claim.Text {
			if err := s.Profile.ConfirmClaim(ctx, source.claim.ID, source.claim.Text, text); err != nil {
				return err
			}
		}
		line.Releases = append(line.Releases, apply.Release{Gate: mark.Gate, Token: mark.Token, Scope: apply.ReleaseClaim, ItemID: line.ID})
		return nil
	})
}

func (s *Service) editLine(ctx context.Context, versionID int64, lineID string, edit func(apply.TextKind, *Line, materials) error) error {
	s.editMu.Lock()
	defer s.editMu.Unlock()
	row, err := s.row(ctx, versionID)
	if err != nil {
		return err
	}
	if row.FrozenAt.Valid {
		return ErrFrozen
	}
	if row.Kind != "tailored" || s.Gate == nil {
		return errors.New("请选择一份定制简历")
	}
	content, err := decodeContent(row.Content)
	if err != nil {
		return err
	}
	m, err := s.materials(ctx)
	if err != nil {
		return err
	}
	var jd string
	if row.JobID.Valid {
		job, err := s.Jobs.Get(ctx, row.JobID.Int64)
		if err != nil {
			return err
		}
		jd = m.safe(job.JD)
	}
	var line *Line
	var kind apply.TextKind
	foreachLine(&content, func(k apply.TextKind, candidate *Line) {
		if candidate.ID == lineID {
			line, kind = candidate, k
		}
	})
	if line == nil {
		return errors.New("找不到这条简历内容")
	}
	if err := edit(kind, line, m); err != nil {
		return err
	}
	if line.Status != Deleted {
		line.Findings = s.check(ctx, *line, kind, m, jd)
		line.Status = Normal
		if len(line.Findings) > 0 {
			line.Status = Marked
		}
	}
	checkDuplicates(&content)
	content.ClaimIDs = usedClaims(content, m)
	row, err = s.save(ctx, row, content, row.Template, int(row.PageTarget), false)
	if err == nil {
		s.schedulePreview(row)
	}
	return err
}
