-- name: CreateMemoryFact :one
INSERT INTO memory_facts (attr, target_id, created_at)
VALUES (sqlc.arg(attr), sqlc.narg(target_id), sqlc.arg(now_ms))
RETURNING id;

-- name: CreateMemoryVersion :one
INSERT INTO memories (fact_id, version, type, condition, content, source_class, status, uses, send_form, in_core,
                      valid_from, valid_to, recorded_at, created_at, updated_at)
VALUES (sqlc.arg(fact_id), sqlc.arg(version), sqlc.arg(type), sqlc.narg(condition), sqlc.arg(content),
        sqlc.arg(source_class), sqlc.arg(status), sqlc.arg(uses), sqlc.narg(send_form), sqlc.arg(in_core),
        sqlc.narg(valid_from), sqlc.narg(valid_to), sqlc.arg(now_ms), sqlc.arg(now_ms), sqlc.arg(updated_at))
RETURNING id;

-- name: SupersedeMemoryVersion :one
UPDATE memories
SET superseded_at = CAST(sqlc.arg(now_ms) AS INTEGER), status = 'retired', updated_at = max(updated_at + 1, CAST(sqlc.arg(now_ms) AS INTEGER))
WHERE id = sqlc.arg(id) AND version = sqlc.arg(version) AND updated_at = sqlc.arg(base_updated_at)
  AND superseded_at IS NULL AND status <> 'deleted'
RETURNING id;

-- name: SetMemoryStatus :one
UPDATE memories
SET status = sqlc.arg(status), updated_at = max(updated_at + 1, CAST(sqlc.arg(now_ms) AS INTEGER))
WHERE id = sqlc.arg(id) AND updated_at = sqlc.arg(base_updated_at)
  AND superseded_at IS NULL AND status <> 'deleted'
RETURNING updated_at;

-- name: AddMemoryEvidence :execrows
INSERT INTO memory_evidence (fact_id, memory_id, source_kind, source_ref, quote, created_at)
VALUES (sqlc.arg(fact_id), sqlc.arg(memory_id), sqlc.arg(source_kind), sqlc.arg(source_ref), sqlc.arg(quote), sqlc.arg(created_at))
ON CONFLICT (fact_id, source_kind, source_ref) DO NOTHING;

-- name: MemoryEvidenceByFact :many
SELECT source_kind, source_ref, quote, created_at
FROM memory_evidence
WHERE fact_id = sqlc.arg(fact_id)
ORDER BY created_at, id;

-- name: MemorySourceRefs :many
SELECT DISTINCT source_ref FROM memory_evidence WHERE fact_id = sqlc.arg(fact_id);

-- name: MemoryFactForVersion :one
SELECT fact_id, status FROM memories WHERE id = sqlc.arg(id);

-- name: MemoryVersions :many
SELECT m.*, f.attr, f.target_id,
       CAST((SELECT count(*) FROM memory_evidence AS e WHERE e.fact_id = m.fact_id) AS INTEGER) AS evidence_count
FROM memories AS m JOIN memory_facts AS f ON f.id = m.fact_id
WHERE m.status <> 'deleted' AND (m.fact_id = CAST(sqlc.arg(fact_id) AS INTEGER) OR m.id IN (
        SELECT value FROM json_each(CAST(sqlc.arg(version_ids) AS TEXT))))
  AND (CAST(sqlc.arg(current_only) AS INTEGER) = 0 OR m.superseded_at IS NULL)
ORDER BY m.version DESC, m.id DESC;

-- name: MemoryExistingIDs :many
SELECT m.id
FROM memory_facts AS f JOIN memories AS m ON m.fact_id = f.id
WHERE f.attr = sqlc.arg(attr) AND (f.target_id IS NULL OR CAST(sqlc.narg(target_id) AS INTEGER) IS NULL OR f.target_id = sqlc.narg(target_id))
  AND m.superseded_at IS NULL AND m.status <> 'deleted'
ORDER BY m.updated_at DESC, m.id DESC;

-- name: MemoryListIDs :many
SELECT m.id
FROM memory_facts AS f JOIN memories AS m ON m.fact_id = f.id
WHERE (CAST(sqlc.arg(filter_target) AS INTEGER) = 0 OR f.target_id IS sqlc.narg(target_id))
  AND m.superseded_at IS NULL AND m.status <> 'deleted'
  AND (CAST(sqlc.arg(statuses) AS TEXT) = '[]' OR m.status IN (
        SELECT value FROM json_each(CAST(sqlc.arg(statuses) AS TEXT))))
ORDER BY f.attr, m.updated_at DESC, m.id DESC;

-- name: MemorySearchIDs :many
SELECT m.id
FROM memories AS m JOIN memory_facts AS f ON f.id = m.fact_id
WHERE m.superseded_at IS NULL AND m.status <> 'deleted'
  AND (f.target_id IS NULL OR f.target_id = CAST(sqlc.arg(target_id) AS INTEGER))
  AND m.status IN (SELECT value FROM json_each(CAST(sqlc.arg(statuses) AS TEXT)))
  AND (CAST(sqlc.arg(attrs) AS TEXT) = '[]' OR f.attr IN (
        SELECT value FROM json_each(CAST(sqlc.arg(attrs) AS TEXT))))
  AND EXISTS (SELECT 1 FROM json_each(m.uses) AS u WHERE u.value = CAST(sqlc.arg(mem_use) AS TEXT))
  AND (m.valid_to IS NULL OR m.valid_to >= CAST(sqlc.arg(at_ms) AS INTEGER))
  AND (CAST(sqlc.arg(like_pattern) AS TEXT) = ''
       OR like(CAST(sqlc.arg(like_pattern) AS TEXT), m.content, '!')
       OR like(CAST(sqlc.arg(like_pattern) AS TEXT), m.send_form, '!'))
ORDER BY f.attr, m.recorded_at DESC, m.id DESC
LIMIT sqlc.arg(max_rows);

-- name: MemorySearchFTSIDs :many
SELECT m.id
FROM memories_fts(sqlc.arg(fts_query))
JOIN memories AS m ON m.id = memories_fts.rowid JOIN memory_facts AS f ON f.id = m.fact_id
WHERE m.superseded_at IS NULL AND m.status <> 'deleted'
  AND (f.target_id IS NULL OR f.target_id = CAST(sqlc.arg(target_id) AS INTEGER))
  AND m.status IN (SELECT value FROM json_each(CAST(sqlc.arg(statuses) AS TEXT)))
  AND (CAST(sqlc.arg(attrs) AS TEXT) = '[]' OR f.attr IN (
        SELECT value FROM json_each(CAST(sqlc.arg(attrs) AS TEXT))))
  AND EXISTS (SELECT 1 FROM json_each(m.uses) AS u WHERE u.value = CAST(sqlc.arg(mem_use) AS TEXT))
  AND (m.valid_to IS NULL OR m.valid_to >= CAST(sqlc.arg(at_ms) AS INTEGER))
ORDER BY memories_fts.rank, f.attr, m.recorded_at DESC, m.id DESC
LIMIT sqlc.arg(max_rows);

-- name: MemoryTombstonesForScope :many
SELECT excluded_sources, deleted_at
FROM memory_tombstones
WHERE attr = sqlc.arg(attr) AND (target_id IS NULL OR CAST(sqlc.narg(target_id) AS INTEGER) IS NULL OR target_id = sqlc.narg(target_id))
ORDER BY deleted_at DESC;

-- name: HasMemoryTombstone :one
SELECT CAST(EXISTS(SELECT 1 FROM memory_tombstones WHERE fact_id = sqlc.arg(fact_id)) AS INTEGER);

-- name: AddMemoryTombstone :one
INSERT INTO memory_tombstones (fact_id, attr, target_id, excluded_sources, deleted_at, created_at)
VALUES (sqlc.arg(fact_id), sqlc.arg(attr), sqlc.narg(target_id), sqlc.arg(excluded_sources), sqlc.arg(now_ms), sqlc.arg(now_ms))
RETURNING id;

-- name: MarkMemoryDeleted :many
UPDATE memories
SET status = 'deleted', updated_at = max(updated_at + 1, CAST(sqlc.arg(now_ms) AS INTEGER))
WHERE fact_id = sqlc.arg(fact_id) AND status <> 'deleted'
RETURNING id;

-- name: GoneMemoryVersions :many
SELECT id FROM memories
WHERE id IN (SELECT value FROM json_each(CAST(sqlc.arg(version_ids) AS TEXT)))
  AND status = 'deleted';

-- name: PurgeMemoryContent :exec
UPDATE memories
SET content = '', send_form = NULL, condition = NULL
WHERE fact_id = sqlc.arg(fact_id) AND status = 'deleted'
  AND (content <> '' OR send_form IS NOT NULL OR condition IS NOT NULL);

-- name: PurgeMemoryQuotes :exec
UPDATE memory_evidence SET quote = NULL WHERE fact_id = sqlc.arg(fact_id) AND quote IS NOT NULL;

-- name: MarkMemoryPurged :exec
UPDATE memory_tombstones SET purged_at = CAST(sqlc.arg(now_ms) AS INTEGER)
WHERE fact_id = sqlc.arg(fact_id) AND purged_at IS NULL;

-- name: ExpireMemoryVersions :many
UPDATE memories
SET status = 'retired', updated_at = max(updated_at + 1, CAST(sqlc.arg(now_ms) AS INTEGER))
WHERE superseded_at IS NULL AND status IN ('active', 'candidate', 'disputed')
  AND valid_to < sqlc.arg(now_ms)
RETURNING id;
