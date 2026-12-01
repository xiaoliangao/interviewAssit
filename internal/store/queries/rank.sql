-- name: RankJob :one
SELECT j.id, j.company_id, c.name AS company, c.aliases, j.title, j.city, j.job_type, j.category,
       j.jd_text, j.page_fields, j.jd_fields, j.detail, j.status
FROM jobs j JOIN companies c ON c.id = j.company_id
WHERE j.id = ?;

-- name: RankJobIDs :many
SELECT id FROM jobs WHERE status <> 'archived' ORDER BY id;

-- name: RankSetJDFields :execrows
UPDATE jobs SET jd_fields = sqlc.arg(fields)
WHERE id = sqlc.arg(id) AND detail = sqlc.arg(detail)
  AND jd_text IS sqlc.narg(jd_text) AND page_fields IS sqlc.narg(page_fields)
  AND jd_fields IS sqlc.narg(previous_fields);

-- name: RankInsertScore :one
INSERT INTO job_scores (job_id, target_id, resume_score, target_score, detail,
                        model, prompt_version, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id;

-- name: RankHistory :many
SELECT * FROM job_scores WHERE job_id = ? AND target_id = ?
ORDER BY created_at DESC, id DESC;

-- name: RankLatest :one
SELECT * FROM job_scores WHERE job_id = ? AND target_id = ?
ORDER BY created_at DESC, id DESC LIMIT 1;
