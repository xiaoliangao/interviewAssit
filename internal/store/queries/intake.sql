-- name: IntakeCreate :one
INSERT INTO imports (kind, title, attachment_id, conversation_id, draft, status, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *;

-- name: IntakeByID :one
SELECT * FROM imports WHERE id = ?;

-- name: IntakeList :many
SELECT * FROM imports
WHERE status IN ('reading', 'draft', 'failed')
ORDER BY created_at DESC, id DESC;

-- name: IntakeChat :one
SELECT * FROM imports
WHERE conversation_id = ? AND kind = 'chat' AND status = 'draft'
ORDER BY id DESC LIMIT 1;

-- name: IntakeSetPath :exec
UPDATE imports SET text_path = ? WHERE id = ?;

-- name: IntakeSave :exec
UPDATE imports SET draft = ?, status = ?, error = ?, updated_at = ? WHERE id = ?;

-- name: IntakeDiscard :exec
UPDATE imports SET draft = '{}', status = 'discarded', error = NULL, updated_at = ? WHERE id = ?;

-- name: IntakeExperience :one
SELECT * FROM experiences WHERE id = ?;

-- name: IntakeFindExperience :one
SELECT id FROM experiences
WHERE kind = ? AND title = ? AND coalesce(org, '') = sqlc.arg(org)
ORDER BY id LIMIT 1;

-- name: IntakeInsertExperience :one
INSERT INTO experiences (kind, title, org, period, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?) RETURNING id;

-- name: IntakeInsertClaim :one
INSERT INTO claims (code, experience_id, title, text, involvement, has_metric, status, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, 'confirmed', ?, ?) RETURNING id;

-- name: IntakeSetClaimCode :exec
UPDATE claims SET code = ? WHERE id = ?;

-- name: IntakeInsertSource :exec
INSERT INTO claim_sources (claim_id, kind, ref, excerpt, created_at)
VALUES (?, ?, ?, ?, ?);
