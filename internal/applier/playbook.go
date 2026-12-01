package applier

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"cv/internal/apply"
	"cv/internal/browser/page"
	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

type playField struct {
	Page    int    `json:"page"`
	Label   string `json:"label"`
	Role    string `json:"role"`
	Key     string `json:"key"`
	Control string `json:"control,omitempty"`
}

type playbook struct {
	Entry  []routeStep
	Fields []playField
}

func (s *Service) loadPlaybook(ctx context.Context, key string) (playbook, error) {
	var p playbook
	err := s.deps.DB.ReadTx(ctx, func(tx *sql.Tx) error {
		row, err := sqlitegen.New(tx).ApplierPlaybook(ctx, key)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		// 同一张表还有官网列表规则。看不懂的旧经验交还循环。
		if row.Entry != "" && json.Unmarshal([]byte(row.Entry), &p.Entry) != nil {
			p.Entry = nil
		}
		if row.Fields != "" && json.Unmarshal([]byte(row.Fields), &p.Fields) != nil {
			p.Fields = nil
		}
		return nil
	})
	return p, err
}

func (s *Service) recordRoute(r *run, n *page.Node) {
	if len(r.Entries) >= 12 {
		return
	}
	name := n.Name
	if n.Role == "link" && r.job.Title != "" && strings.Contains(label(name), label(r.job.Title)) {
		name = "@job"
	}
	if cleanLabel(name, r.values.items) {
		r.Entries = append(r.Entries, routeStep{Role: n.Role, Label: name})
	}
}

func (s *Service) rejectPlaybook(ctx context.Context, r *run) {
	flow := &r.slot.flow
	if flow.replayAttempted {
		return
	}
	flow.replayAttempted = true
	flow.replay = playbook{}
	err := s.deps.DB.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		err := sqlitegen.New(tx).FailApplierPlaybook(ctx, r.PlaybookKey)
		return []store.Change{{Table: "site_playbooks"}}, err
	})
	if err != nil && s.deps.Log != nil {
		s.deps.Log.Warn("站点经验失配未能写入计数")
	}
}

func (s *Service) replayCommand(ctx context.Context, r *run, snap page.Snapshot, visible map[page.ElemRef]*Field) (command, bool) {
	flow := &r.slot.flow
	p := flow.replay
	if r.level == apply.LevelDraft || flow.replayAttempted {
		return command{}, false
	}
	if flow.replayIndex < len(p.Entry) && len(visible) == 0 {
		step := p.Entry[flow.replayIndex]
		match := step.Label
		if match == "@job" {
			match = r.job.Title
		}
		var ref page.ElemRef
		for _, node := range nodes(snap) {
			if node.Role != step.Role || node.Disabled || !sameLabel(node.Name, match) {
				continue
			}
			if ref != "" {
				s.rejectPlaybook(ctx, r)
				return command{}, false
			}
			ref = node.Ref
		}
		if ref != "" {
			return command{Tool: "click", Element: ref}, true
		}
		s.rejectPlaybook(ctx, r)
		return command{}, false
	}
	if len(visible) == 0 || !flow.jobLocated {
		return command{}, false
	}
	for _, learned := range p.Fields {
		if learned.Page != r.Page {
			continue
		}
		var ref page.ElemRef
		var f *Field
		for id, field := range visible {
			if !sameLabel(learned.Label, field.Label) || learned.Role != field.Role {
				continue
			}
			if ref != "" {
				s.rejectPlaybook(ctx, r)
				return command{}, false
			}
			ref, f = id, field
		}
		if f == nil {
			s.rejectPlaybook(ctx, r)
			return command{}, false
		}
		if !r.values.canFill(f.Label, learned.Key) || f.State == apply.FieldFilled {
			continue
		}
		if fieldValueKey(f) == learned.Key && f.ReadBack == "" {
			return command{Tool: "read_back", Element: ref}, true
		}
		return command{Tool: "fill", Element: ref, Key: learned.Key}, true
	}
	return command{}, false
}

func (s *Service) savePlaybook(ctx context.Context, tx *sql.Tx, r *checkpoint, values localValues) error {
	fields := make([]playField, 0, len(r.Fields))
	for _, f := range r.Fields {
		if f.State != apply.FieldFilled || !localKey.MatchString(f.Key) || !cleanLabel(f.Label, values.items) || values.items[f.Key] == "" {
			continue
		}
		control := ""
		switch f.Role {
		case "combobox":
			control = "combobox"
		case "textbox":
			if strings.Contains(label(f.Label), "日期") || strings.Contains(label(f.Label), "date") {
				control = "date"
			}
		}
		fields = append(fields, playField{Page: f.Page, Label: f.Label, Role: f.Role, Key: f.Key, Control: control})
	}
	route := make([]routeStep, 0, len(r.Entries))
	for _, entry := range r.Entries {
		if cleanLabel(entry.Label, values.items) {
			route = append(route, entry)
		}
	}
	if len(fields) == 0 && len(route) == 0 {
		return nil
	}
	entryJSON, err := json.Marshal(route)
	if err != nil {
		return err
	}
	fieldsJSON, err := json.Marshal(fields)
	if err != nil {
		return err
	}
	return sqlitegen.New(tx).SaveApplierPlaybook(ctx, sqlitegen.SaveApplierPlaybookParams{
		Key: r.PlaybookKey, Entry: sql.NullString{String: string(entryJSON), Valid: true},
		Fields: sql.NullString{String: string(fieldsJSON), Valid: true}, NowMs: sql.NullInt64{Int64: s.deps.Now().UnixMilli(), Valid: true},
	})
}
