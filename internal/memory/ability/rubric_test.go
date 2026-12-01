package ability

import (
	"database/sql"
	"errors"
	"slices"
	"testing"
	"time"

	"cv/internal/store"
	"cv/internal/store/sqlitegen"
)

func requireOK(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func abilityTestDB(t *testing.T) (*store.DB, time.Time) {
	t.Helper()
	db, err := store.Open(t.Context(), t.TempDir())
	requireOK(t, err)
	t.Cleanup(func() { requireOK(t, db.Close()) })
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	execTestSQL(t, db, `INSERT INTO targets (id, name, job_type, created_at, updated_at)
		VALUES (1, '后端开发 · 实习', 'intern', 1, 1), (2, '后端开发 · 校招', 'campus', 2, 2)`)
	return db, now
}

func execTestSQL(t *testing.T, db *store.DB, statement string, args ...any) {
	t.Helper()
	requireOK(t, db.Write(t.Context(), func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(t.Context(), statement, args...)
		return nil, err
	}))
}

func saveAndConfirm(t *testing.T, s *Service, targetID, revision int64, item DraftItem) ConfirmDraftResult {
	t.Helper()
	saved, err := s.SaveDraft(t.Context(), SaveDraftRequest{TargetID: targetID, Revision: revision, Items: []DraftItem{item}})
	requireOK(t, err)
	draft, err := s.GetDraft(t.Context(), targetID)
	requireOK(t, err)
	result, err := s.ConfirmDraft(t.Context(), ConfirmDraftRequest{TargetID: targetID, Revision: saved.Revision,
		ItemKeys: []string{draft.Items[0].Key}})
	requireOK(t, err)
	return result
}

func TestAbilityRubricVersionsAndDirectionScope(t *testing.T) {
	db, now := abilityTestDB(t)
	s, err := New(Deps{DB: db, Now: func() time.Time { return now }})
	requireOK(t, err)
	ctx := t.Context()
	preset := Catalog()[0]
	first := DraftItem{Key: preset.Key, Name: "实习消息队列", Aliases: []string{"实习消息", "Kafka"}, Criteria: preset.Criteria}
	partial := DraftItem{Key: first.Key, Name: first.Name, Criteria: Criteria{"A": "只有一档"}}
	saved, err := s.SaveDraft(ctx, SaveDraftRequest{TargetID: 1, Items: []DraftItem{partial}})
	requireOK(t, err)
	if _, err := s.ConfirmDraft(ctx, ConfirmDraftRequest{TargetID: 1, Revision: saved.Revision, ItemKeys: []string{first.Key}}); err == nil {
		t.Fatal("只有一档的草稿通过确认")
	}
	intern := saveAndConfirm(t, s, 1, saved.Revision, first)
	for _, test := range []struct {
		name string
		run  func() error
	}{
		{"旧草稿保存", func() error {
			_, err := s.SaveDraft(ctx, SaveDraftRequest{TargetID: 1, Revision: saved.Revision, Items: []DraftItem{partial}})
			return err
		}},
		{"旧草稿确认", func() error {
			_, err := s.ConfirmDraft(ctx, ConfirmDraftRequest{TargetID: 1, Revision: saved.Revision, ItemKeys: []string{first.Key}})
			return err
		}},
	} {
		t.Run(test.name, func(t *testing.T) {
			if err := test.run(); !errors.Is(err, ErrRevision) {
				t.Fatalf("错误 = %v", err)
			}
		})
	}

	second := DraftItem{Key: first.Key, Name: "校招消息队列", Aliases: []string{"校招消息"}, Criteria: Catalog()[0].Criteria}
	second.Criteria["B"] = "验证消费组再平衡时的延迟。"
	campus := saveAndConfirm(t, s, 2, 0, second)
	if intern.SkillIDs[0] == campus.SkillIDs[0] {
		t.Fatal("两个方向共用了能力编号")
	}
	for _, test := range []struct {
		targetID, id int64
		item         DraftItem
		otherAlias   string
	}{
		{1, intern.SkillIDs[0], first, second.Aliases[0]},
		{2, campus.SkillIDs[0], second, first.Aliases[0]},
	} {
		rows, err := s.Skills(ctx, test.targetID, false)
		requireOK(t, err)
		history, err := s.RubricHistory(ctx, test.targetID, test.id)
		requireOK(t, err)
		matcher, err := s.TargetMatcher(ctx, test.targetID, false)
		requireOK(t, err)
		matches := matcher.Match(test.item.Aliases[0])
		if len(rows) != 1 || rows[0].Name != test.item.Name || len(history) != 1 || history[0].Criteria["B"] != test.item.Criteria["B"] ||
			len(matches) != 1 || matches[0].Key != test.item.Key || len(matcher.Match(test.otherAlias)) != 0 {
			t.Fatalf("方向 %d 的清单、别名或标准串用：%+v %+v", test.targetID, rows, history)
		}
	}

	id := intern.SkillIDs[0]
	execTestSQL(t, db, `UPDATE target_skills SET eval_epoch = 1, eval_hash = 'demo' WHERE skill_id = ?`, id)
	execTestSQL(t, db, `INSERT INTO skill_grades (skill_id, grade, evidence, model, prompt_version, created_at, rubric_version, eval_epoch, input_hash)
		VALUES (?, 'B', '{}', 'fake', 'test-v1', 1, 1, 1, 'demo')`, id)
	first.SkillID, first.Name = id, "事件投递"
	renamed := saveAndConfirm(t, s, 1, intern.Revision, first)
	requireOK(t, db.ReadTx(ctx, func(tx *sql.Tx) error {
		var current string
		err := tx.QueryRowContext(ctx, `SELECT g.grade FROM target_skills t JOIN skill_grades g
			ON g.skill_id = t.skill_id AND g.rubric_version = t.rubric_version AND g.eval_epoch = t.eval_epoch
			WHERE t.skill_id = ?`, id).Scan(&current)
		if err == nil && current != "B" {
			t.Fatalf("改名后当前档 = %q", current)
		}
		return err
	}))
	matcher, err := s.TargetMatcher(ctx, 1, false)
	requireOK(t, err)
	if len(matcher.Match("实习消息队列")) != 1 {
		t.Fatal("仅改名后旧名称未能匹配")
	}

	first.Criteria["B"] = "实现事务性发件箱并验证重复投递。"
	replaced := saveAndConfirm(t, s, 1, renamed.Revision, first)
	disabled, err := s.SetEnabled(ctx, SetEnabledRequest{TargetID: 1, SkillID: id, Revision: replaced.Revision})
	requireOK(t, err)
	list, err := s.List(ctx, 1)
	requireOK(t, err)
	if list.State != "empty" || list.Groups[2].Count != 0 || list.Revision != disabled.Revision {
		t.Fatalf("停用后仍有当前能力：%+v", list)
	}
	draft, err := s.Draft(ctx, DraftRequest{TargetID: 1})
	requireOK(t, err)
	view, err := s.GetDraft(ctx, 1)
	requireOK(t, err)
	if slices.ContainsFunc(view.Items, func(item DraftItem) bool { return item.Key == first.Key }) {
		t.Fatal("停用的键被重新起草")
	}
	_, err = s.SetEnabled(ctx, SetEnabledRequest{TargetID: 1, SkillID: id, Revision: draft.Revision, Enabled: true})
	requireOK(t, err)
	history, err := s.RubricHistory(ctx, 1, id)
	requireOK(t, err)
	if len(history) != 2 || history[0].Version != 2 || history[1].Version != 1 || history[0].Criteria["B"] != first.Criteria["B"] {
		t.Fatalf("恢复后评级标准历史 = %+v", history)
	}
	requireOK(t, db.ReadTx(ctx, func(tx *sql.Tx) error {
		var count int
		err := tx.QueryRowContext(ctx, "SELECT count(*) FROM skill_grades WHERE skill_id = ? AND grade = 'B'", id).Scan(&count)
		if err == nil && count != 1 {
			t.Fatal("恢复后旧档位记录丢失")
		}
		return err
	}))
	if _, err := s.RubricHistory(ctx, 2, id); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("跨方向查历史 = %v", err)
	}
}

func TestAbilityMergePreservesIDsAndVersion(t *testing.T) {
	db, now := abilityTestDB(t)
	s, err := New(Deps{DB: db, Now: func() time.Time { return now }})
	requireOK(t, err)
	ctx := t.Context()
	preset := Catalog()[0]
	keep := saveAndConfirm(t, s, 1, 0, DraftItem{Key: preset.Key, Name: preset.Name, Aliases: preset.Aliases, Criteria: preset.Criteria})
	remove := saveAndConfirm(t, s, 1, keep.Revision, DraftItem{Name: "自定义日志传输", Aliases: []string{"独有术语"}, Criteria: preset.Criteria})
	loser, winner := remove.SkillIDs[0], keep.SkillIDs[0]
	merged, err := s.Merge(ctx, MergeRequest{TargetID: 1, KeepSkillID: winner, RemoveSkillID: loser, Revision: remove.Revision})
	requireOK(t, err)
	matcher, err := s.TargetMatcher(ctx, 1, false)
	requireOK(t, err)
	if matches := matcher.Match("独有术语"); len(matches) != 1 || matches[0].Key != preset.Key {
		t.Fatalf("合并别名 = %+v", matches)
	}
	for _, id := range []int64{winner, loser} {
		history, err := s.RubricHistory(ctx, 1, id)
		requireOK(t, err)
		if len(history) != 1 || history[0].SkillID != id {
			t.Fatalf("合并后的独立历史 = %+v", history)
		}
	}
	if _, err := s.SetEnabled(ctx, SetEnabledRequest{TargetID: 1, SkillID: loser, Revision: merged.Revision, Enabled: true}); !errors.Is(err, ErrAlias) {
		t.Fatalf("恢复冲突别名 = %v", err)
	}
	requireOK(t, db.ReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := sqlitegen.New(tx).AbilityTargetSkills(ctx, 1)
		if err == nil && (len(rows) != 2 || rows[0].DisabledAt.Valid || !rows[1].DisabledAt.Valid) {
			t.Fatalf("合并后能力状态 = %+v", rows)
		}
		return err
	}))
}
