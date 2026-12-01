-- name: ApplierPlaybook :one
SELECT coalesce(entry, '') AS entry, coalesce(fields, '') AS fields
FROM site_playbooks WHERE key = ?;

-- name: SaveApplierPlaybook :exec
INSERT INTO site_playbooks (key, entry, fields, verified_at, created_at, updated_at, success_count)
VALUES (sqlc.arg(key), sqlc.arg(entry), sqlc.arg(fields), sqlc.arg(now_ms), sqlc.arg(now_ms), sqlc.arg(now_ms), 1)
ON CONFLICT(key) DO UPDATE SET entry = excluded.entry, fields = excluded.fields,
  success_count = site_playbooks.success_count + 1, verified_at = excluded.verified_at, updated_at = excluded.updated_at;

-- name: FailApplierPlaybook :exec
UPDATE site_playbooks SET fail_count = fail_count + 1 WHERE key = ?;

-- name: AddApplierNarrative :one
INSERT INTO narratives (application_id, label, text, claims, status, created_at, updated_at)
VALUES (sqlc.arg(application_id), sqlc.arg(label), sqlc.arg(text), sqlc.arg(claims), 'draft', sqlc.arg(now_ms), sqlc.arg(now_ms))
RETURNING id;

-- name: ApplierNarrative :one
SELECT * FROM narratives WHERE application_id = ? AND id = ?;

-- name: ApplierApprovedNarratives :many
SELECT id, label, text FROM narratives WHERE application_id = ? AND status = 'approved' ORDER BY id;

-- name: UpdateApplierNarrative :execrows
UPDATE narratives SET status = sqlc.arg(status), findings = sqlc.arg(findings), updated_at = sqlc.arg(now_ms)
WHERE application_id = sqlc.arg(application_id) AND id = sqlc.arg(id) AND status = 'draft';

-- name: ApplierSpend :one
SELECT CAST(coalesce(sum(cost_micro_cny), 0) AS INTEGER) AS cost,
       CAST(coalesce(sum(u.kind = 'llm' AND cost_micro_cny IS NULL AND u.provider <> 'typesafe'), 0) AS INTEGER) AS unpriced
FROM usage AS u WHERE u.trace_id = sqlc.arg(trace_id) AND u.kind IN ('llm', 'search')
  AND u.task_id IN (SELECT tasks.id FROM tasks WHERE tasks.kind = 'apply.run');

-- name: ApplierAction :one
SELECT * FROM outward_actions WHERE kind = 'apply' AND target_ref = ?
  AND state IN ('intended', 'clicked', 'confirmed', 'unknown') ORDER BY id DESC LIMIT 1;

-- name: ConfirmApplierAction :execrows
UPDATE outward_actions SET state = 'confirmed', receipt = sqlc.arg(receipt), updated_at = sqlc.arg(now_ms)
WHERE id = sqlc.arg(id) AND kind = 'apply' AND task_id IS NULL AND state = 'intended';

-- name: ApplierSnapshotKinds :many
SELECT DISTINCT kind FROM snapshots WHERE application_id = sqlc.arg(application_id) AND id > sqlc.arg(after_id);

-- name: ApplierLatestSnapshot :one
SELECT CAST(coalesce(max(id), 0) AS INTEGER) FROM snapshots WHERE application_id = ?;

-- name: MoveApplierReservation :execrows
UPDATE outward_actions SET created_at = sqlc.arg(now_ms), updated_at = sqlc.arg(now_ms)
WHERE id = sqlc.arg(id) AND state = 'intended' AND task_id IS NULL AND kind = 'apply';

-- name: PendingAutomaticApplications :many
SELECT CAST(json_extract(value, '$.application_id') AS INTEGER) AS application_id
FROM settings
WHERE key LIKE 'applier.run.%' AND json_valid(value)
  AND json_extract(value, '$.automatic') = 1
  AND json_extract(value, '$.status') IN ('submission_inflight', 'submission_pending');
