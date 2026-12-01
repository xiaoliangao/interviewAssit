-- name: AbilityCurrentTarget :one
SELECT id FROM targets WHERE archived_at IS NULL
ORDER BY id IS CAST((SELECT value FROM settings WHERE key = 'profile.current_target') AS INTEGER) DESC, created_at, id
LIMIT 1;

-- name: AbilityGetDraft :one
SELECT * FROM ability_drafts WHERE target_id = ?;

-- name: AbilityPutDraft :exec
INSERT INTO ability_drafts (target_id, revision, body, model, prompt_version, updated_at)
VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT(target_id) DO UPDATE SET revision = excluded.revision, body = excluded.body,
  model = excluded.model, prompt_version = excluded.prompt_version, updated_at = excluded.updated_at;

-- name: AbilityTargetSkills :many
SELECT ts.*, s.name, s.synonyms FROM target_skills ts JOIN skills s ON s.id = ts.skill_id
WHERE ts.target_id = ? ORDER BY ts.skill_id;

-- name: AbilityHasSkillKey :one
SELECT EXISTS (SELECT 1 FROM target_skills WHERE skill_key = ?);

-- name: AbilityCreateSkill :one
INSERT INTO skills (domain, name, synonyms) VALUES (?, ?, ?) RETURNING id;

-- name: AbilityLinkSkill :exec
INSERT INTO target_skills (target_id, skill_id, skill_key, updated_at) VALUES (?, ?, ?, ?);

-- name: AbilityEditSkill :exec
UPDATE skills SET name = sqlc.arg(name), synonyms = sqlc.arg(synonyms) WHERE id = sqlc.arg(id);

-- name: AbilitySetDisabled :exec
UPDATE target_skills SET disabled_at = sqlc.narg(disabled_at), updated_at = sqlc.arg(updated_at)
WHERE skill_id = sqlc.arg(skill_id);

-- name: AbilityTouchSkill :exec
UPDATE target_skills SET updated_at = sqlc.arg(updated_at) WHERE skill_id = sqlc.arg(skill_id);

-- name: AbilityUpdateRubricVersion :exec
UPDATE target_skills SET rubric_version = sqlc.arg(rubric_version), updated_at = sqlc.arg(updated_at)
WHERE skill_id = sqlc.arg(skill_id);

-- name: AbilityPutCriterion :exec
INSERT INTO rubrics (skill_id, grade, criterion, confirmed_at) VALUES (?, ?, ?, ?)
ON CONFLICT(skill_id, grade) DO UPDATE SET criterion = excluded.criterion, confirmed_at = excluded.confirmed_at;

-- name: AbilityAppendRubric :exec
INSERT INTO ability_rubric_versions (skill_id, version, criteria, model, prompt_version, confirmed_at)
VALUES (?, ?, ?, ?, ?, ?);

-- name: AbilityRubricVersion :one
SELECT * FROM ability_rubric_versions WHERE skill_id = ? AND version = ?;

-- name: AbilityRubricHistory :many
SELECT * FROM ability_rubric_versions WHERE skill_id = ? ORDER BY version DESC;

-- name: AbilityDraftAppliedJobs :many
WITH ranked AS (
  SELECT j.id, j.dedupe_key, j.jd_fields, j.fetched_at,
         row_number() OVER (PARTITION BY j.dedupe_key ORDER BY j.fetched_at DESC, j.id DESC) AS copy
  FROM applications a JOIN jobs j ON j.id = a.job_id
  WHERE a.target_id = sqlc.arg(target_id)
    AND a.status NOT IN ('draft', 'greeted') AND (a.applied_at IS NOT NULL OR a.status <> 'closed')
    AND j.fetched_at BETWEEN CAST(sqlc.arg(since) AS INTEGER) AND CAST(sqlc.arg(now_ms) AS INTEGER)
    AND json_type(j.jd_fields, '$.skills') = 'array' AND json_array_length(j.jd_fields, '$.skills') > 0
)
SELECT id, dedupe_key, jd_fields FROM ranked WHERE copy = 1
ORDER BY fetched_at DESC, id DESC LIMIT 100;

-- name: AbilityDraftSameTypeJobs :many
SELECT id, dedupe_key, title, category, jd_fields FROM jobs
WHERE job_type = sqlc.arg(job_type)
  AND fetched_at BETWEEN CAST(sqlc.arg(since) AS INTEGER) AND CAST(sqlc.arg(now_ms) AS INTEGER)
  AND json_type(jd_fields, '$.skills') = 'array' AND json_array_length(jd_fields, '$.skills') > 0
ORDER BY fetched_at DESC, id DESC;

-- name: AbilityDraftQuestions :many
SELECT q.id, q.text
FROM questions q JOIN question_sources qs ON qs.question_id = q.id JOIN mianjing m ON m.id = qs.mianjing_id
WHERE q.origin = 'mianjing'
  AND COALESCE(m.published_at, m.created_at) BETWEEN CAST(sqlc.arg(since) AS INTEGER) AND CAST(sqlc.arg(now_ms) AS INTEGER)
  AND EXISTS (
    SELECT 1 FROM applications a JOIN jobs j ON j.id = a.job_id
    WHERE a.target_id = sqlc.arg(target_id)
      AND a.status NOT IN ('draft', 'greeted') AND (a.applied_at IS NOT NULL OR a.status <> 'closed')
      AND ((m.origin = 'personal' AND m.application_id = a.id) OR
           (m.origin = 'public' AND ((m.company_id = j.company_id AND m.role = j.title)
             OR (q.company_id = j.company_id AND q.role = j.title))))
  )
GROUP BY q.id ORDER BY max(COALESCE(m.published_at, m.created_at)) DESC, q.id DESC LIMIT 50;

-- name: AbilityConfirmedClaims :many
SELECT id, code, text, created_at, updated_at FROM claims WHERE status = 'confirmed' ORDER BY id;

-- name: AbilityProjectSources :many
SELECT s.id, s.claim_id, s.kind, s.ref, s.excerpt, s.ability_code_verified, s.created_at
FROM claim_sources s JOIN claims c ON c.id = s.claim_id
WHERE c.status = 'confirmed' AND s.kind IN ('github', 'upload') AND s.excerpt IS NOT NULL
ORDER BY s.id;

-- name: AbilityEvidenceInterviews :many
SELECT i.id, i.application_id, i.kind, i.review, i.recap, i.meta, i.ended_at, i.created_at, i.updated_at,
       a.target_id AS application_target_id
FROM interviews i LEFT JOIN applications a ON a.id = i.application_id
WHERE ((i.kind = 'real' AND i.recap IS NOT NULL AND a.target_id = sqlc.arg(target_id))
   OR (i.kind = 'mock' AND i.ended_at IS NOT NULL AND i.review IS NOT NULL
       AND (a.target_id = sqlc.arg(target_id) OR i.application_id IS NULL)))
ORDER BY i.id;

-- name: AbilityQuestionNames :many
SELECT id, text FROM questions
WHERE id IN (SELECT value FROM json_each(CAST(sqlc.arg(ids) AS TEXT)));

-- name: AbilityActiveTargetIDs :many
SELECT DISTINCT t.id FROM targets t JOIN target_skills s ON s.target_id = t.id
WHERE t.archived_at IS NULL AND s.disabled_at IS NULL AND s.rubric_version > 0 ORDER BY t.id;

-- name: AbilityAssignSnapshot :exec
UPDATE target_skills SET eval_epoch = sqlc.arg(eval_epoch), eval_hash = sqlc.narg(eval_hash)
WHERE skill_id = sqlc.arg(skill_id);

-- name: AbilityWriteEvidenceLinks :exec
UPDATE target_skills SET evidence_links = sqlc.arg(evidence_links), updated_at = sqlc.arg(updated_at)
WHERE skill_id = sqlc.arg(skill_id);

-- name: AbilityAppendGrade :one
INSERT INTO skill_grades (skill_id, grade, evidence, model, prompt_version, created_at, rubric_version, eval_epoch, input_hash)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (skill_id, eval_epoch) WHERE eval_epoch IS NOT NULL DO NOTHING
RETURNING id;

-- name: AbilityGradeAt :one
SELECT * FROM skill_grades WHERE skill_id = sqlc.arg(skill_id)
  AND eval_epoch = sqlc.arg(eval_epoch) AND rubric_version = sqlc.arg(rubric_version);

-- name: AbilityGradeHistory :many
SELECT * FROM skill_grades WHERE skill_id = ? ORDER BY created_at DESC, id DESC;

-- name: AbilityCountCorrectionSamples :one
SELECT count(*) FROM skill_grades
WHERE id IN (SELECT value FROM json_each(CAST(sqlc.arg(ids) AS TEXT)))
  AND json_extract(evidence, '$.trigger') = 'manual_correction';

-- name: AbilityResumeUnconfigured :exec
UPDATE tasks SET state = 'queued', next_run_at = sqlc.arg(now_ms), updated_at = sqlc.arg(now_ms), last_error = NULL
WHERE id = sqlc.arg(id) AND kind = 'ability.evaluate' AND state = 'waiting_user' AND last_error = sqlc.arg(unconfigured);

-- name: AbilityBaselineTargets :many
SELECT t.id, t.name
FROM targets t JOIN applications a ON a.target_id = t.id
WHERE t.archived_at IS NULL AND a.status NOT IN ('draft', 'greeted')
  AND a.applied_at BETWEEN CAST(sqlc.arg(since) AS INTEGER) AND CAST(sqlc.arg(now_ms) AS INTEGER)
GROUP BY t.id
ORDER BY count(*) DESC, t.id
LIMIT 3;

-- name: AbilityPriorityJobs :many
SELECT DISTINCT j.company_id, j.title, j.jd_fields
FROM applications a JOIN jobs j ON j.id = a.job_id
WHERE a.target_id = ? AND a.status NOT IN ('draft', 'greeted')
  AND (a.applied_at IS NOT NULL OR a.status <> 'closed')
  AND json_array_length(j.jd_fields, '$.skills') > 0;
