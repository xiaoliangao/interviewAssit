package ability

import (
	"database/sql"
	"os"
	"path/filepath"
	"testing"

	"cv/internal/store"

	"github.com/pressly/goose/v3"
)

func TestAbilityMigrationKeepsLegacyRows(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	old, err := sql.Open("sqlite", filepath.Join(dir, "app.db"))
	requireOK(t, err)
	old.SetMaxOpenConns(1)
	defer old.Close()
	provider, err := goose.NewProvider(goose.DialectSQLite3, old,
		os.DirFS("../../store/migrations"), goose.WithDisableGlobalRegistry(true))
	requireOK(t, err)
	_, err = provider.UpTo(ctx, 5)
	requireOK(t, err)
	_, err = old.ExecContext(ctx, `
		INSERT INTO targets (id, name, job_type, created_at, updated_at) VALUES (1, '后端开发', 'intern', 1, 1);
		INSERT INTO experiences (id, kind, title, created_at, updated_at) VALUES (1, 'project', '示例经历', 1, 1);
		INSERT INTO claims (id, code, experience_id, text, status, created_at, updated_at) VALUES (1, 'E01', 1, '示例要点', 'confirmed', 1, 1);
		INSERT INTO claim_sources (id, claim_id, kind, ref, created_at) VALUES (1, 1, 'github', '旧链接', 1);
		INSERT INTO skills (id, domain, name) VALUES (1, '后端', '旧技能');
		INSERT INTO rubrics (skill_id, grade, criterion) VALUES (1, 'C', '旧标准');
		INSERT INTO skill_grades (id, skill_id, grade, evidence, model, prompt_version, created_at)
			VALUES (1, 1, 'C', '{}', 'legacy', 'legacy', 1), (2, 1, 'D', '{}', 'legacy', 'legacy', 2);
	`)
	requireOK(t, err)
	requireOK(t, old.Close())

	db, err := store.Open(ctx, dir)
	requireOK(t, err)
	t.Cleanup(func() { requireOK(t, db.Close()) })
	requireOK(t, db.ReadTx(ctx, func(tx *sql.Tx) error {
		var oldGrades, verified, targetSkills int
		err := tx.QueryRowContext(ctx, `SELECT
			(SELECT count(*) FROM skill_grades WHERE rubric_version IS NULL AND eval_epoch IS NULL AND input_hash IS NULL),
			(SELECT ability_code_verified FROM claim_sources WHERE id = 1),
			(SELECT count(*) FROM target_skills)`).Scan(&oldGrades, &verified, &targetSkills)
		if err == nil && (oldGrades != 2 || verified != 0 || targetSkills != 0) {
			t.Fatalf("旧档位 = %d，旧出处标记 = %d，自动归属数量 = %d", oldGrades, verified, targetSkills)
		}
		return err
	}))
	execTestSQL(t, db, `INSERT INTO skill_grades (skill_id, grade, evidence, model, prompt_version, created_at, rubric_version, eval_epoch, input_hash)
		VALUES (1, 'C', '{}', 'fake', 'test', 3, 1, 1, 'input')`)
	err = db.Write(ctx, func(tx *sql.Tx) ([]store.Change, error) {
		_, err := tx.ExecContext(ctx, `INSERT INTO skill_grades
			(skill_id, grade, evidence, model, prompt_version, created_at, rubric_version, eval_epoch, input_hash)
			VALUES (1, 'C', '{}', 'fake', 'test', 4, 2, 1, 'duplicate')`)
		return nil, err
	})
	if err == nil {
		t.Fatal("同一技能同一代次允许写入第二条")
	}
}
