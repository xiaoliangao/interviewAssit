-- name: ProfileExperiences :many
SELECT * FROM experiences
ORDER BY created_at DESC, id DESC;

-- name: ProfileClaims :many
SELECT * FROM claims WHERE status = 'confirmed' ORDER BY experience_id, id;

-- name: ProfileResumeContents :many
SELECT content FROM resume_versions WHERE json_type(content, '$.claim_ids') = 'array';

-- name: ProfileSources :many
SELECT source.id, source.claim_id, source.kind, source.ref, source.excerpt,
  CAST(coalesce(file.title, imported.title, '') AS TEXT) AS name
FROM claim_sources AS source
JOIN claims AS claim ON claim.id = source.claim_id AND claim.status = 'confirmed'
LEFT JOIN attachments AS file ON source.kind = 'upload' AND source.ref = 'attachment:' || file.id
LEFT JOIN imports AS imported ON source.kind IN ('resume', 'paste', 'chat') AND source.ref = 'import:' || imported.id
ORDER BY source.claim_id, source.id;

-- name: ProfileClaim :one
SELECT * FROM claims WHERE id = ? AND status = 'confirmed';

-- name: ProfileUpdateClaim :exec
UPDATE claims SET title = sqlc.narg(title), text = sqlc.arg(text),
  involvement = sqlc.narg(involvement), has_metric = sqlc.arg(has_metric), updated_at = sqlc.arg(updated_at)
WHERE id = sqlc.arg(id);

-- name: ProfileInsertSource :one
INSERT INTO claim_sources (claim_id, kind, ref, excerpt, created_at)
VALUES (?, ?, ?, ?, ?) RETURNING id;

-- name: ProfileAddEvidence :one
INSERT INTO claim_sources (claim_id, kind, ref, created_at)
SELECT sqlc.arg(claim_id), 'upload', 'attachment:' || file.id, sqlc.arg(created_at)
FROM attachments AS file
JOIN claims AS claim ON claim.id = sqlc.arg(claim_id) AND claim.status = 'confirmed'
WHERE file.id = sqlc.arg(attachment_id)
  AND NOT EXISTS (SELECT 1 FROM claim_sources
    WHERE claim_id = claim.id AND kind = 'upload' AND ref = 'attachment:' || file.id)
RETURNING id;

-- name: ProfileDeleteSource :one
DELETE FROM claim_sources WHERE claim_sources.id = ?
  AND claim_id IN (SELECT claims.id FROM claims WHERE status = 'confirmed')
RETURNING claim_sources.id;

-- name: ProfileDeleteClaim :one
DELETE FROM claims WHERE id = ? AND status = 'confirmed' RETURNING id;

-- name: ProfileDeleteExperienceClaims :exec
DELETE FROM claims WHERE experience_id = ?;

-- name: ProfileDeleteExperience :one
DELETE FROM experiences WHERE id = ? RETURNING id;

-- name: ProfileUpdateExperience :one
UPDATE experiences
SET title = coalesce(sqlc.narg(title), title),
    org = CASE WHEN sqlc.narg(org) IS NULL THEN org ELSE nullif(sqlc.narg(org), '') END,
    period = CASE WHEN sqlc.narg(period) IS NULL THEN period ELSE nullif(sqlc.narg(period), '') END,
    updated_at = max(updated_at+1, sqlc.arg(updated_at))
WHERE id = sqlc.arg(id)
RETURNING id;

-- name: ProfileTargets :many
SELECT target.*, CAST(coalesce((SELECT min(id) FROM resume_versions
  WHERE target_id = target.id AND kind = 'master'), 0) AS INTEGER) AS master_id
FROM targets AS target WHERE archived_at IS NULL ORDER BY created_at, id;

-- name: ProfileTarget :one
SELECT * FROM targets WHERE id = ? AND archived_at IS NULL;

-- name: ProfileCreateTarget :one
INSERT INTO targets (name, job_type, created_at, updated_at)
VALUES (?, ?, ?, ?) RETURNING *;

-- name: ProfileCreateMaster :one
INSERT INTO resume_versions (target_id, kind, title, content, created_at, updated_at)
VALUES (?, 'master', ?, '{"claim_ids":[]}', ?, ?) RETURNING id;

-- name: ProfileUpdateTarget :exec
UPDATE targets SET name = sqlc.arg(name), job_type = sqlc.arg(job_type),
  prefs = sqlc.arg(prefs), updated_at = sqlc.arg(updated_at)
WHERE id = sqlc.arg(id);

-- name: ProfileArchiveTarget :one
UPDATE targets SET archived_at = sqlc.arg(archived_at), updated_at = sqlc.arg(updated_at)
WHERE id = sqlc.arg(id) AND archived_at IS NULL RETURNING id;

-- name: ProfileRegistryTimes :many
SELECT key, updated_at FROM registry_fields;

-- name: ProfileInsertAttachment :one
INSERT INTO attachments (kind, title, path, sha256, size, created_at)
VALUES (?, ?, ?, ?, ?, ?) RETURNING *;

-- name: ProfileAttachments :many
SELECT * FROM attachments WHERE sqlc.arg(kind) = '' OR kind = sqlc.arg(kind)
ORDER BY created_at DESC, id DESC;

-- name: ProfileAttachmentByHash :one
SELECT * FROM attachments WHERE sha256 = ? ORDER BY id LIMIT 1;

-- name: ProfileAttachment :one
SELECT * FROM attachments WHERE id = ?;

-- name: ProfileRenameAttachment :one
UPDATE attachments SET title = sqlc.arg(title), path = sqlc.arg(path)
WHERE id = sqlc.arg(id) RETURNING id;

-- name: ProfileDetachImport :many
UPDATE imports SET attachment_id = NULL, updated_at = sqlc.arg(updated_at)
WHERE attachment_id = sqlc.arg(attachment_id)
RETURNING id;

-- name: ProfileDeleteAttachmentSources :many
DELETE FROM claim_sources WHERE kind = 'upload' AND ref = 'attachment:' || sqlc.arg(attachment_id)
RETURNING id;

-- name: ProfileDeleteAttachment :exec
DELETE FROM attachments WHERE id = ?;

-- name: ProfileAttachmentPaths :many
SELECT DISTINCT path FROM attachments;

-- name: ProfileHasConfirmedClaim :one
SELECT EXISTS(SELECT 1 FROM claims WHERE status = 'confirmed');

-- name: ProfileHasTarget :one
SELECT EXISTS(SELECT 1 FROM targets WHERE archived_at IS NULL);
