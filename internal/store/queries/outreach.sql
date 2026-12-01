-- name: OutreachJob :one
SELECT j.id, j.external_id, j.title, j.jd_text, j.updated_at, c.name AS company
FROM jobs AS j JOIN companies AS c ON c.id = j.company_id
WHERE j.id = ? AND j.platform = 'boss' AND j.status = 'open';

-- name: OutreachResumeMatches :one
SELECT EXISTS(SELECT 1 FROM resume_versions
WHERE id = ? AND job_id = ? AND target_id = ? AND kind = 'tailored');

-- name: OutreachApprovedGreetings :many
SELECT a.id, a.target_ref, a.payload_hash, a.proposal_id, a.trace_id, p.items
FROM outward_actions a
JOIN proposals p ON p.id = a.proposal_id
WHERE a.kind = 'greet' AND p.kind = 'outward.greet' AND a.state = 'intended' AND a.task_id IS NULL
  AND p.status IN ('done', 'partial', 'approved')
  AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.idempotency_key = 'outreach.approved:' || a.id)
ORDER BY a.id;

-- name: OutreachWaitingImages :many
SELECT value FROM settings
WHERE key GLOB 'outreach.draft:*'
  AND json_extract(value, '$.thread.key') = sqlc.arg(thread_key)
  AND json_extract(value, '$.image_state') = 'waiting_reply';

-- name: OutreachGreetUsed :one
SELECT count(*) FROM outward_actions
WHERE kind = 'greet' AND state NOT IN ('failed', 'canceled')
  AND (task_id IS NOT NULL OR proposal_id IS NULL)
  AND CAST(coalesce(json_extract(receipt, '$.confirmed_at'), updated_at) AS INTEGER) >= CAST(sqlc.arg(start_ms) AS INTEGER)
  AND CAST(coalesce(json_extract(receipt, '$.confirmed_at'), updated_at) AS INTEGER) < CAST(sqlc.arg(end_ms) AS INTEGER);

-- name: OutreachInsertMessage :one
INSERT INTO messages (channel, thread_key, direction, application_id, body, parsed, received_at, created_at)
SELECT 'boss', sqlc.arg(thread_key), sqlc.arg(direction), sqlc.narg(application_id), sqlc.arg(body),
       sqlc.arg(parsed), sqlc.arg(received_at), sqlc.arg(created_at)
WHERE NOT EXISTS (
  SELECT 1 FROM messages AS m WHERE m.channel = 'boss' AND m.thread_key = sqlc.arg(thread_key)
  AND json_extract(m.parsed, '$.boss_key') = sqlc.arg(boss_key)
) RETURNING id;

-- name: OutreachLinkMessages :many
UPDATE messages SET application_id = sqlc.arg(application_id)
WHERE channel = 'boss' AND thread_key = sqlc.arg(thread_key) AND application_id IS NULL
RETURNING id;

-- name: OutreachConfirmedGreetings :many
SELECT s.value FROM settings s JOIN outward_actions a ON a.id = json_extract(s.value, '$.action_id')
WHERE s.key GLOB 'outreach.draft:*' AND a.state = 'confirmed'
  AND (json_extract(s.value, '$.greeting_frozen') IS NULL OR (
       json_extract(s.value, '$.attach_image') = 1 AND json_extract(s.value, '$.image_state') IS NULL));

-- name: OutreachConfirmedAttachments :many
SELECT s.value FROM settings s JOIN outward_actions a ON a.id = CASE
    WHEN s.key GLOB 'outreach.draft:*' THEN json_extract(s.value, '$.image_action_id')
    ELSE json_extract(s.value, '$.resume.action_id') END
WHERE a.state = 'confirmed' AND (
  (s.key GLOB 'outreach.draft:*' AND json_extract(s.value, '$.image_state') IS NOT 'confirmed') OR
  (s.key GLOB 'outreach.result:*' AND json_extract(s.value, '$.resume.application_id') IS NULL));
