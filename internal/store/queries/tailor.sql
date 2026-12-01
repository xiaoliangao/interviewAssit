-- name: TailorVersion :one
SELECT * FROM resume_versions WHERE id = ?;

-- name: TailorMaster :one
SELECT * FROM resume_versions WHERE target_id = ? AND kind = 'master' ORDER BY id LIMIT 1;

-- name: TailorVersions :many
SELECT * FROM resume_versions
WHERE target_id = sqlc.arg(target_id) AND (sqlc.arg(job_id) = 0 OR job_id = sqlc.arg(job_id))
ORDER BY created_at DESC, id DESC;

-- name: TailorDrafts :many
SELECT id FROM resume_versions WHERE parent_id = ? AND frozen_at IS NULL ORDER BY id;

-- name: TailorInsert :one
INSERT INTO resume_versions (target_id, parent_id, kind, job_id, title, content, page_target, template, created_at, updated_at)
VALUES (?, ?, 'tailored', ?, ?, ?, ?, ?, ?, ?) RETURNING *;

-- name: TailorSave :execrows
UPDATE resume_versions SET content = sqlc.arg(content), template = sqlc.arg(template),
  page_target = sqlc.arg(page_target), density = NULL, updated_at = sqlc.arg(updated_at)
WHERE id = sqlc.arg(id) AND updated_at = sqlc.arg(previous_at) AND frozen_at IS NULL;

-- name: TailorDensity :execrows
UPDATE resume_versions SET density = sqlc.narg(density)
WHERE id = sqlc.arg(id) AND updated_at = sqlc.arg(updated_at) AND frozen_at IS NULL;

-- name: TailorFreeze :execrows
UPDATE resume_versions SET frozen_at = sqlc.narg(frozen_at)
WHERE id = sqlc.arg(id) AND frozen_at IS NULL;

-- name: TailorTaskResult :one
SELECT CAST(value AS TEXT) FROM settings WHERE key = ?;

-- name: TailorTaskPutResult :exec
INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
ON CONFLICT(key) DO NOTHING;
