package applier

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"

	"cv/internal/apply"
	"cv/internal/browser"
	"cv/internal/browser/page"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type fieldEdit struct {
	Label string `json:"label"`
	Key   string `json:"key"`
}

func (r *run) trackManualEdit(ctx context.Context, ref page.ElemRef, f *Field) {
	key := fieldValueKey(f)
	if r.level != apply.LevelFill || key == "" || !cleanLabel(f.Label, r.values.items) {
		return
	}
	flow := &r.slot.flow
	if flow.editToken == "" {
		token := make([]byte, 16)
		rand.Read(token)
		flow.editToken = hex.EncodeToString(token)
		flow.editIndices = make(map[string]int)
	}
	index := flow.editIndices[f.id]
	if index == 0 {
		index = len(flow.editFields) + 1
	}
	if err := r.tools.TrackApplyField(ctx, r.slot.page, ref, flow.editToken, index); err != nil {
		return
	}
	edit := fieldEdit{Label: f.Label, Key: key}
	if index > len(flow.editFields) {
		flow.editFields = append(flow.editFields, edit)
		flow.editIndices[f.id] = index
	} else {
		flow.editFields[index-1] = edit
	}
}

func (s *Service) recordManualEdits(ctx context.Context, slot *runSlot, p browser.Page) error {
	flow := &slot.flow
	if flow.editToken == "" || flow.editsSaved {
		return nil
	}
	domain := siteDomain(p.URL())
	if domain == "" {
		return nil
	}
	var changes []fieldEdit
	for i, field := range flow.editFields {
		changed, err := s.deps.Tools.ObservedApplyEdit(ctx, p, flow.editToken, i+1)
		if err != nil {
			return err
		}
		if changed {
			changes = append(changes, field)
		}
	}
	if len(changes) == 0 {
		return nil
	}
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		q := sqlitegen.New(tx)
		key := editKey(domain)
		raw, err := q.GetSetting(ctx, key)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		var history []fieldEdit
		if raw != "" {
			if err := json.Unmarshal([]byte(raw), &history); err != nil {
				return nil, err
			}
		}
		for _, edit := range changes {
			if !slices.Contains(history, edit) {
				history = append(history, edit)
			}
		}
		rawJSON, err := json.Marshal(history[max(0, len(history)-40):])
		if err != nil {
			return nil, err
		}
		_, err = q.PutSetting(ctx, sqlitegen.PutSettingParams{Key: key, Value: string(rawJSON), UpdatedAt: s.deps.Now().UnixMilli()})
		return []store.Change{{Table: "settings"}}, err
	})
	flow.editsSaved = err == nil
	return err
}

func editKey(domain string) string { return "applier.edits." + domain }
