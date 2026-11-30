package memory

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"

	"cv/internal/llm/redact"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
)

var privatePlaceholder = regexp.MustCompile(`(?i)⟦(?:NAME|PHONE|EMAIL|ID|ADDRESS|ACCOUNT|MEETING)_[0-9]+⟧`)

func privateText(text string) bool {
	return privatePlaceholder.MatchString(text) || redact.MaskForLog(text) != text
}

func validUse(use Use) bool {
	return use == UseAssistant || use == UseRank || use == UseSchedule || use == UseMock
}

func defaultUses(attr Attr, typ Type) []Use {
	switch {
	case typ == TypePreference:
		return []Use{UseAssistant, UseRank}
	case attr == RecentUnavailable:
		return []Use{UseAssistant, UseSchedule}
	case attr == PerfInterview:
		return []Use{UseAssistant, UseMock}
	default:
		return []Use{UseAssistant}
	}
}

func validateMemory(m *Memory) error {
	info, ok := Attrs[m.Attr]
	if !ok {
		return ErrUnknownAttr
	}
	m.Type = info.Type
	m.Condition = strings.TrimSpace(m.Condition)
	if m.TargetID < 0 {
		return errors.New("记忆的求职方向编号无效")
	}
	if strings.TrimSpace(m.Content) == "" {
		return errors.New("记忆内容不能为空")
	}
	if m.ValidFrom != nil && m.ValidTo != nil && m.ValidFrom.After(*m.ValidTo) {
		return errors.New("记忆有效期的开始不能晚于结束")
	}
	for _, text := range []string{m.Content, m.SendForm, m.Condition} {
		if privateText(text) {
			return errors.New("身份和联系方式只用于登记，不能写入记忆")
		}
	}
	uses := make([]Use, 0, len(m.Uses))
	for _, use := range m.Uses {
		if !validUse(use) {
			return errors.New("记忆用途无效")
		}
		if !slices.Contains(uses, use) {
			uses = append(uses, use)
		}
	}
	if len(uses) == 0 {
		uses = defaultUses(m.Attr, m.Type)
	}
	m.Uses = uses
	return nil
}

func validateEvidence(items []Evidence) error {
	if len(items) == 0 {
		return ErrNoEvidence
	}
	for _, item := range items {
		if strings.TrimSpace(item.SourceRef) == "" || strings.TrimSpace(item.Quote) == "" || item.At.IsZero() {
			return ErrNoEvidence
		}
		switch item.SourceKind {
		case "conversation_item", "message", "form", "mock", "application", "memory":
		default:
			return errors.New("记忆证据的来源无效")
		}
		if privateText(item.Quote) || privateText(item.SourceRef) {
			return errors.New("记忆证据包含身份或联系方式")
		}
	}
	return nil
}

func (s *Service) Commit(ctx context.Context, w Write, origin Origin) (Outcome, error) {
	m := Memory{
		Attr: w.Attr, TargetID: w.TargetID, Condition: w.Condition, Content: w.Content,
		SendForm: w.SendForm, Source: w.Source, Uses: w.Uses, ValidFrom: w.ValidFrom, ValidTo: w.ValidTo,
		Status: Candidate,
	}
	if err := validateMemory(&m); err != nil {
		return Outcome{}, err
	}
	if err := validateEvidence(w.Evidence); err != nil {
		return Outcome{}, err
	}
	switch w.Source {
	case Stated:
		m.Status = Active
	case Observed, Inferred:
	default:
		return Outcome{}, errors.New("记忆来源类别无效")
	}
	if w.FactID < 0 || (w.FactID == 0 && w.BaseVersion != 0) {
		return Outcome{}, ErrStale
	}

	var result Outcome
	var rival Memory
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		now := s.deps.Now().UnixMilli()
		reason, err := blockedByTombstones(ctx, q, m, w.Evidence)
		if err != nil {
			return nil, err
		}
		if reason != "" {
			result = Outcome{Action: "dropped", Reason: reason}
			return nil, nil
		}

		var base Memory
		if w.FactID != 0 {
			base, err = currentMemory(ctx, q, w.FactID)
			if err != nil {
				return nil, err
			}
			if base.Version != w.BaseVersion {
				return nil, ErrStale
			}
			if base.Attr != m.Attr || base.TargetID != m.TargetID {
				return nil, errors.New("已有事实的属性和求职方向不能更改")
			}
			if sameDefinition(base, m) {
				return appendUnchanged(ctx, q, base, w.Evidence, &result)
			}
		}

		existing, err := existingMemories(ctx, q, m.Attr, m.TargetID)
		if err != nil {
			return nil, err
		}
		if base.ID == 0 || m.Source != Stated {
			for _, old := range existing {
				if old.Status != Retired && sameDefinition(old, m) && (base.ID == 0 || old.Status == Disputed) {
					return appendUnchanged(ctx, q, old, w.Evidence, &result)
				}
			}
		}

		var losers []Memory
		var lost bool
		rival, losers, lost = judgeConflict(m, base, existing)
		if lost {
			result = Outcome{Action: "dropped", Reason: "冲突的记忆已经由你提供"}
			return nil, nil
		}
		action, reason := "added", ""
		if rival.ID != 0 {
			m.Status = Disputed
			action, reason = "disputed", "与另一条记忆冲突，需要你确认"
			// 待裁决版本另存，保持用户已确认的版本可用。
			if base.Status == Active {
				base = Memory{}
			}
		} else if base.Status == Active && base.Source == Stated && m.Source != Stated {
			base = Memory{}
		} else if base.ID == 0 {
			for _, old := range losers {
				if old.TargetID == m.TargetID && old.Condition == m.Condition {
					base = old
					break
				}
			}
		}
		if base.ID != 0 && action == "added" {
			action = "updated"
		}

		saved, changes, err := insertVersion(ctx, q, base, m, w.Evidence, now)
		if err != nil {
			return nil, err
		}
		if rival.ID == 0 {
			for _, old := range losers {
				if old.ID == base.ID {
					continue
				}
				if _, err := setStatus(ctx, q, old, Retired, now); err != nil {
					return nil, err
				}
				changes = append(changes, memoryChange(old.ID))
			}
		}
		result = Outcome{Action: action, Reason: reason, Memory: saved}
		return changes, nil
	})
	if err != nil {
		return Outcome{}, err
	}
	if result.Action == "disputed" {
		result.ProposalID = s.createConflictCard(ctx, origin, rival, result.Memory)
	}
	return result, nil
}

func sameDefinition(a, b Memory) bool {
	return a.TargetID == b.TargetID && a.Condition == b.Condition && a.Content == b.Content &&
		millisValue(a.ValidFrom) == millisValue(b.ValidFrom) && millisValue(a.ValidTo) == millisValue(b.ValidTo)
}

func appendUnchanged(ctx context.Context, q *sqlitegen.Queries, m Memory, evidence []Evidence, result *Outcome) ([]store.Change, error) {
	added, err := addEvidence(ctx, q, m, evidence)
	if err != nil {
		return nil, err
	}
	m.EvidenceCount += added
	*result = Outcome{Action: "unchanged", Reason: "当前版本内容相同", Memory: m}
	if added != 0 {
		return []store.Change{memoryChange(m.ID)}, nil
	}
	return nil, nil
}

func addEvidence(ctx context.Context, q *sqlitegen.Queries, m Memory, evidence []Evidence) (int, error) {
	added := 0
	for _, item := range evidence {
		count, err := q.AddMemoryEvidence(ctx, sqlitegen.AddMemoryEvidenceParams{
			FactID: m.FactID, MemoryID: targetValue(m.ID), SourceKind: item.SourceKind,
			SourceRef: item.SourceRef, Quote: textValue(item.Quote), CreatedAt: item.At.UnixMilli(),
		})
		if err != nil {
			return 0, err
		}
		added += int(count)
	}
	return added, nil
}

func insertVersion(ctx context.Context, q *sqlitegen.Queries, base, m Memory, evidence []Evidence, now int64) (Memory, []store.Change, error) {
	var changes []store.Change
	m.FactID, m.Version, m.UpdatedAt = base.FactID, base.Version+1, now
	m.RecordedAt, m.SupersededAt = time.UnixMilli(now).UTC(), nil
	m.EvidenceCount = base.EvidenceCount
	if base.ID == 0 {
		factID, err := q.CreateMemoryFact(ctx, sqlitegen.CreateMemoryFactParams{
			Attr: string(m.Attr), TargetID: targetValue(m.TargetID), NowMs: now,
		})
		if err != nil {
			return Memory{}, nil, err
		}
		m.FactID = factID
	} else {
		_, err := q.SupersedeMemoryVersion(ctx, sqlitegen.SupersedeMemoryVersionParams{
			ID: base.ID, Version: base.Version, BaseUpdatedAt: base.UpdatedAt, NowMs: now,
		})
		if errors.Is(err, sql.ErrNoRows) {
			return Memory{}, nil, ErrStale
		}
		if err != nil {
			return Memory{}, nil, err
		}
		m.UpdatedAt = max(base.UpdatedAt+1, now)
		changes = append(changes, memoryChange(base.ID))
	}

	uses, err := json.Marshal(m.Uses)
	if err != nil {
		return Memory{}, nil, err
	}
	var inCore int64
	if m.InCore {
		inCore = 1
	}
	m.ID, err = q.CreateMemoryVersion(ctx, sqlitegen.CreateMemoryVersionParams{
		FactID: m.FactID, Version: m.Version, Type: string(m.Type), Condition: textValue(m.Condition),
		Content: m.Content, SourceClass: string(m.Source), Status: string(m.Status), Uses: string(uses),
		SendForm: textValue(m.SendForm), InCore: inCore, ValidFrom: millisValue(m.ValidFrom),
		ValidTo: millisValue(m.ValidTo), NowMs: now, UpdatedAt: m.UpdatedAt,
	})
	var sqliteErr *sqlite.Error
	if errors.As(err, &sqliteErr) && sqliteErr.Code() == sqlite3.SQLITE_CONSTRAINT_UNIQUE {
		return Memory{}, nil, ErrStale
	}
	if err != nil {
		return Memory{}, nil, err
	}

	m.ValidFrom = timeValue(millisValue(m.ValidFrom))
	m.ValidTo = timeValue(millisValue(m.ValidTo))
	added, err := addEvidence(ctx, q, m, evidence)
	if err != nil {
		return Memory{}, nil, err
	}
	m.EvidenceCount += added
	return m, append(changes, memoryChange(m.ID)), nil
}

func (s *Service) Confirm(ctx context.Context, factID int64) (Memory, error) {
	return s.changeCandidate(ctx, factID, Active)
}

func (s *Service) RetireCandidate(ctx context.Context, factID int64, _ string) error {
	_, err := s.changeCandidate(ctx, factID, Retired)
	if errors.Is(err, ErrDeleted) {
		return nil
	}
	return err
}

func (s *Service) changeCandidate(ctx context.Context, factID int64, status Status) (Memory, error) {
	var result Memory
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		m, err := currentMemory(ctx, q, factID)
		if err != nil {
			return nil, err
		}
		if m.Status != Candidate {
			result = m
			return nil, nil
		}
		result, err = setStatus(ctx, q, m, status, s.deps.Now().UnixMilli())
		if err != nil {
			return nil, err
		}
		return []store.Change{memoryChange(m.ID)}, nil
	})
	if err != nil {
		return Memory{}, err
	}
	return result, nil
}

func (s *Service) Update(ctx context.Context, e Edit) (Memory, error) {
	var result Memory
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		base, err := currentMemory(ctx, q, e.FactID)
		if err != nil {
			return nil, err
		}
		if base.Version != e.BaseVersion {
			return nil, ErrStale
		}
		m := base
		if e.Content != nil {
			m.Content = *e.Content
		}
		if e.SendForm != nil {
			m.SendForm = *e.SendForm
		}
		if e.Condition != nil {
			m.Condition = *e.Condition
		}
		if e.Uses != nil {
			m.Uses = e.Uses
		}
		if e.ClearValid {
			m.ValidFrom, m.ValidTo = nil, nil
		} else {
			if e.ValidFrom != nil {
				m.ValidFrom = e.ValidFrom
			}
			if e.ValidTo != nil {
				m.ValidTo = e.ValidTo
			}
		}
		m.Source, m.Status = Stated, Active
		if err := validateMemory(&m); err != nil {
			return nil, err
		}
		saved, changes, err := insertVersion(ctx, q, base, m, nil, s.deps.Now().UnixMilli())
		result = saved
		return changes, err
	})
	if err != nil {
		return Memory{}, err
	}
	return result, nil
}
