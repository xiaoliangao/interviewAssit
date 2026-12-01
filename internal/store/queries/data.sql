-- name: ListPlaceholders :many
SELECT token, category, plain, registry_key, sealed
FROM placeholder_map WHERE scope_kind = ? AND scope_id = ? ORDER BY id;

-- name: InsertPlaceholder :one
INSERT INTO placeholder_map (scope_kind, scope_id, token, category, plain, registry_key, sealed, created_at)
SELECT sqlc.arg(scope_kind), sqlc.arg(scope_id), sqlc.arg(token), sqlc.arg(category),
       sqlc.narg(plain), sqlc.narg(registry_key), sqlc.narg(sealed), sqlc.arg(created_at)
WHERE sqlc.arg(scope_kind) <> 'conversation'
   OR EXISTS (SELECT 1 FROM conversations WHERE id = sqlc.arg(scope_id))
RETURNING id;

-- name: ListRegistryFields :many
SELECT key, value, encrypted FROM registry_fields ORDER BY key;

-- name: PutRegistryField :one
INSERT INTO registry_fields (key, value, encrypted, source, updated_at)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT (key) DO UPDATE SET value = excluded.value, encrypted = excluded.encrypted,
    source = excluded.source, updated_at = excluded.updated_at
RETURNING key;

-- name: GetSetting :one
SELECT value FROM settings WHERE key = ?;

-- name: PutSetting :one
INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
RETURNING key;

-- name: InsertUsage :one
INSERT INTO usage (kind, task, provider, model, input_tokens, output_tokens, units,
    cache_read_tokens, cache_write_tokens,
    conversation_id, task_id, trace_id, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id;

-- name: MonthlyModelUsage :one
SELECT count(*) AS calls,
       CAST(coalesce(sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0)), 0) AS INTEGER) AS tokens
FROM usage
WHERE created_at >= sqlc.arg(month_start) AND created_at < sqlc.arg(month_end)
  AND kind = 'llm' AND provider <> 'typesafe';

-- name: DeleteObsoleteBillingSettings :execrows
DELETE FROM settings WHERE key IN ('models.prices', 'fx.rates', 'budget.monthly_cny',
                                  'agent.turn_budget_cny', 'applier.cost_cap');

-- name: CloseObsoleteBudgetCards :many
UPDATE proposals SET status = 'done', decided_at = sqlc.arg(now), updated_at = max(updated_at + 1, sqlc.arg(now))
WHERE status = 'pending' AND (
    (kind = 'system.budget' AND source = 'system') OR
    (kind = 'apply.attention' AND json_extract(items, '$.dedupe_key') GLOB 'apply.attention:*:cost_limit:*')
)
RETURNING id;

-- name: InsertExternalItem :one
INSERT INTO conversation_items (id, conversation_id, parent_id, kind, content, details, created_at)
SELECT max(coalesce((SELECT max(id) FROM conversation_items), 0),
           coalesce((SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'agent.deleted_item_id'), 0)) + 1,
       sqlc.arg(conversation_id), sqlc.narg(parent_id), 'external', sqlc.arg(content), sqlc.arg(details), sqlc.arg(created_at)
WHERE sqlc.narg(parent_id) IS NULL OR EXISTS (
    SELECT 1 FROM conversation_items AS parent
    WHERE parent.id = sqlc.narg(parent_id) AND parent.conversation_id = sqlc.arg(conversation_id)
)
RETURNING id;

-- name: ExportClaims :many
SELECT e.id AS experience_id, e.kind, e.title, e.org, e.period,
       c.id AS claim_id, c.code, c.text, c.involvement, c.has_metric, c.status,
       s.id AS source_id, s.kind AS source_kind, s.ref, s.excerpt
FROM experiences AS e JOIN claims AS c ON c.experience_id = e.id
LEFT JOIN claim_sources AS s ON s.claim_id = c.id
ORDER BY e.id, c.code, c.id, s.id;

-- name: InsertSnapshot :one
INSERT INTO snapshots (application_id, kind, origin, version, sha256, path, text_path,
    source_path, template_version, engine_version, created_at)
VALUES (sqlc.arg(application_id), sqlc.arg(kind), sqlc.arg(origin),
    (SELECT coalesce(max(version), 0) + 1 FROM snapshots
      WHERE application_id = sqlc.arg(application_id) AND kind = sqlc.arg(kind)),
    sqlc.arg(sha256), sqlc.arg(path), sqlc.narg(text_path), sqlc.narg(source_path),
    sqlc.narg(template_version), sqlc.narg(engine_version), sqlc.arg(created_at))
RETURNING *;

-- name: ListSnapshots :many
SELECT * FROM snapshots WHERE application_id = ? AND kind = ? ORDER BY version;

-- name: ListJobs :many
SELECT id, platform, external_id, company_id, title, city, status, fetched_at
FROM jobs ORDER BY id DESC;

-- name: SearchJobsFTS :many
SELECT j.id, j.platform, j.external_id, j.company_id, j.title, j.city, j.status, j.fetched_at
FROM jobs_fts(sqlc.arg(query)) JOIN jobs AS j ON j.id = jobs_fts.rowid
ORDER BY jobs_fts.rowid DESC
LIMIT sqlc.arg(max_rows);

-- name: SearchJobsLIKE :many
SELECT id, platform, external_id, company_id, title, city, status, fetched_at
FROM jobs
WHERE like(sqlc.arg(pattern), title, '!') OR like(sqlc.arg(pattern), jd_text, '!')
ORDER BY id DESC LIMIT sqlc.arg(max_rows);

-- name: GetRegistryField :one
SELECT key, value, encrypted, source, updated_at FROM registry_fields WHERE key = ?;

-- name: InsertRegistryField :exec
INSERT INTO registry_fields (key, value, encrypted, source, updated_at) VALUES (?, ?, ?, ?, ?);

-- name: DeleteRegistryField :execrows
DELETE FROM registry_fields WHERE key = ?;

-- name: SealRegistryPlaceholders :exec
UPDATE placeholder_map SET sealed = sqlc.arg(sealed), registry_key = NULL WHERE registry_key = sqlc.arg(key);

-- name: MoveRegistryPlaceholders :exec
UPDATE placeholder_map SET registry_key = sqlc.arg(to_key) WHERE registry_key = sqlc.arg(from_key);
