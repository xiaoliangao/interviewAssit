-- 能力清单按方向归属，旧技能和历史仍保留原编号。
-- +goose Up
CREATE TABLE target_skills (
  target_id INTEGER NOT NULL REFERENCES targets(id),
  skill_id INTEGER PRIMARY KEY REFERENCES skills(id),
  skill_key TEXT NOT NULL,
  rubric_version INTEGER NOT NULL DEFAULT 0 CHECK (rubric_version >= 0),
  eval_epoch INTEGER NOT NULL DEFAULT 0 CHECK (eval_epoch >= 0),
  eval_hash TEXT,
  evidence_links TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(evidence_links)),
  disabled_at INTEGER,
  updated_at INTEGER NOT NULL,
  UNIQUE (target_id, skill_key)
) STRICT;

CREATE TABLE ability_drafts (
  target_id INTEGER PRIMARY KEY REFERENCES targets(id),
  revision INTEGER NOT NULL CHECK (revision > 0),
  body TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(body)),
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE ability_rubric_versions (
  skill_id INTEGER NOT NULL REFERENCES target_skills(skill_id),
  version INTEGER NOT NULL CHECK (version > 0),
  criteria TEXT NOT NULL CHECK (json_valid(criteria)),
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  confirmed_at INTEGER NOT NULL,
  PRIMARY KEY (skill_id, version)
) STRICT;

ALTER TABLE claim_sources ADD COLUMN ability_code_verified INTEGER NOT NULL DEFAULT 0
  CHECK (ability_code_verified IN (0,1) AND (ability_code_verified = 0 OR kind IN ('github','upload')));
ALTER TABLE skill_grades ADD COLUMN rubric_version INTEGER CHECK (rubric_version > 0);
ALTER TABLE skill_grades ADD COLUMN eval_epoch INTEGER CHECK (eval_epoch > 0);
ALTER TABLE skill_grades ADD COLUMN input_hash TEXT;
CREATE UNIQUE INDEX ability_grade_epoch ON skill_grades(skill_id, eval_epoch) WHERE eval_epoch IS NOT NULL;
