-- name: InsertProposal :one
INSERT INTO proposals (kind, title, items, status, source, source_id, expires_at, created_at, updated_at)
VALUES (sqlc.arg(kind), sqlc.arg(title), sqlc.arg(items), 'pending', sqlc.arg(source),
        sqlc.narg(source_id), sqlc.narg(expires_at), sqlc.arg(now_ms), sqlc.arg(now_ms))
RETURNING *;

-- name: ProposalByID :one
SELECT * FROM proposals WHERE id = ?;

-- name: PendingProposalByKey :one
SELECT * FROM proposals
WHERE status = 'pending' AND json_extract(items, '$.dedupe_key') = sqlc.arg(dedupe_key)
ORDER BY id LIMIT 1;

-- name: ListPendingProposals :many
SELECT * FROM proposals WHERE status = 'pending'
ORDER BY (source = 'system' OR kind GLOB 'system.*') DESC, created_at DESC, id DESC;

-- name: ExpirableProposals :many
SELECT * FROM proposals
WHERE status = 'pending' AND source <> 'system' AND kind NOT GLOB 'system.*'
  AND (expires_at <= sqlc.arg(now_ms) OR kind IN ('outward.apply', 'application'))
ORDER BY id;

-- name: RefreshPendingProposal :one
UPDATE proposals SET title = sqlc.arg(title), items = sqlc.arg(items),
  expires_at = sqlc.narg(expires_at), updated_at = sqlc.arg(now_ms)
WHERE id = sqlc.arg(id) AND status = 'pending'
RETURNING *;

-- name: DecidePendingProposal :one
UPDATE proposals SET status = sqlc.arg(status), items = sqlc.arg(items),
  decided_at = sqlc.narg(decided_at), updated_at = sqlc.arg(updated_at)
WHERE id = sqlc.arg(id) AND status = 'pending'
RETURNING *;

-- name: ProposalJobStatus :one
SELECT status FROM jobs WHERE id = ?;

-- name: ProposalTargetVersion :one
SELECT updated_at FROM (
  SELECT updated_at FROM agenda_items WHERE sqlc.arg(target_table) = 'agenda_items' AND agenda_items.id = CAST(sqlc.arg(target_key) AS TEXT)
  UNION ALL SELECT updated_at FROM applications WHERE sqlc.arg(target_table) = 'applications' AND applications.id = CAST(sqlc.arg(target_key) AS TEXT)
  UNION ALL SELECT updated_at FROM claims WHERE sqlc.arg(target_table) = 'claims' AND claims.id = CAST(sqlc.arg(target_key) AS TEXT)
  UNION ALL SELECT updated_at FROM companies WHERE sqlc.arg(target_table) = 'companies' AND companies.id = CAST(sqlc.arg(target_key) AS TEXT)
  UNION ALL SELECT updated_at FROM experiences WHERE sqlc.arg(target_table) = 'experiences' AND experiences.id = CAST(sqlc.arg(target_key) AS TEXT)
  UNION ALL SELECT updated_at FROM feed_posts WHERE sqlc.arg(target_table) = 'feed_posts' AND feed_posts.id = CAST(sqlc.arg(target_key) AS TEXT)
  UNION ALL SELECT updated_at FROM interviews WHERE sqlc.arg(target_table) = 'interviews' AND interviews.id = CAST(sqlc.arg(target_key) AS TEXT)
  UNION ALL SELECT updated_at FROM jobs WHERE sqlc.arg(target_table) = 'jobs' AND jobs.id = CAST(sqlc.arg(target_key) AS TEXT)
  UNION ALL SELECT updated_at FROM memories WHERE sqlc.arg(target_table) = 'memories' AND memories.id = CAST(sqlc.arg(target_key) AS TEXT)
  UNION ALL SELECT updated_at FROM offers WHERE sqlc.arg(target_table) = 'offers' AND offers.id = CAST(sqlc.arg(target_key) AS TEXT)
  UNION ALL SELECT updated_at FROM resume_versions WHERE sqlc.arg(target_table) = 'resume_versions' AND resume_versions.id = CAST(sqlc.arg(target_key) AS TEXT)
  UNION ALL SELECT updated_at FROM settings WHERE sqlc.arg(target_table) = 'settings' AND settings.key = CAST(sqlc.arg(target_key) AS TEXT)
  UNION ALL SELECT updated_at FROM targets WHERE sqlc.arg(target_table) = 'targets' AND targets.id = CAST(sqlc.arg(target_key) AS TEXT)
);

-- name: ReserveProposalAction :one
INSERT INTO outward_actions (kind, target_ref, payload_hash, dedupe_key, proposal_id, state, trace_id, created_at, updated_at)
VALUES (sqlc.arg(kind), sqlc.arg(target_ref), sqlc.arg(payload_hash), sqlc.arg(dedupe_key),
        sqlc.narg(proposal_id), 'intended', sqlc.arg(trace_id), sqlc.arg(now_ms), sqlc.arg(now_ms))
ON CONFLICT (kind, dedupe_key) WHERE state NOT IN ('failed', 'canceled') DO NOTHING
RETURNING id;
