-- name: AgentCreateConversation :one
INSERT INTO conversations (title, status, created_at, updated_at)
VALUES (sqlc.arg(title), 'done', sqlc.arg(now_ms), sqlc.arg(now_ms)) RETURNING *;

-- name: AgentConversation :one
SELECT * FROM conversations WHERE id = ?;

-- name: AgentConversations :many
SELECT * FROM conversations ORDER BY updated_at DESC, id DESC;

-- name: AgentUpdateConversation :one
UPDATE conversations SET status = ?, leaf_id = ?, inbox = ?, updated_at = ?
WHERE id = ? RETURNING *;

-- name: AgentSetMemoryOptOut :one
UPDATE conversations SET memory_opt_out = ?, updated_at = ? WHERE id = ? RETURNING *;

-- name: AgentInsertItem :one
INSERT INTO conversation_items (conversation_id, parent_id, kind, content, details, model, tool_state, client_id, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *;

-- name: AgentItems :many
SELECT * FROM conversation_items WHERE conversation_id = ? ORDER BY id;

-- name: AgentItemByClient :one
SELECT id FROM conversation_items WHERE conversation_id = ? AND client_id = ?;

-- name: AgentToolState :exec
UPDATE conversation_items SET tool_state = sqlc.arg(state)
WHERE id = sqlc.arg(id) AND kind = 'tool' AND tool_state = 'started';

-- name: AgentLatestTurn :one
SELECT * FROM tasks
WHERE kind = 'agent_turn' AND json_extract(params, '$.conversation_id') = CAST(sqlc.arg(conversation_id) AS INTEGER)
ORDER BY id DESC LIMIT 1;

-- name: AgentSaveTurn :execrows
UPDATE tasks SET params = sqlc.arg(params)
WHERE id = sqlc.arg(id) AND kind = 'agent_turn' AND state = 'running' AND lease_until > sqlc.arg(now_ms);

-- name: AgentPendingExtractions :many
SELECT id, CAST(json_extract(params, '$.conversation_id') AS INTEGER) AS conversation_id,
  CAST(json_extract(params, '$.extract_at') AS INTEGER) AS extract_at
FROM tasks
WHERE kind = 'agent_turn' AND json_extract(params, '$.extract_at') IS NOT NULL
ORDER BY id;

-- name: AgentMarkExtractionPending :exec
UPDATE tasks SET params = json_set(params, '$.extract_at', CAST(sqlc.arg(extract_at) AS INTEGER))
WHERE id = sqlc.arg(id) AND kind = 'agent_turn';

-- name: AgentClearPendingExtraction :exec
UPDATE tasks SET params = json_remove(params, '$.extract_at')
WHERE id = sqlc.arg(id) AND kind = 'agent_turn'
  AND CAST(json_extract(params, '$.extract_at') AS INTEGER) = CAST(sqlc.arg(extract_at) AS INTEGER);

-- name: AgentFinishedBackground :many
SELECT DISTINCT item.conversation_id, task.id
FROM conversation_items AS item
JOIN tasks AS task ON task.id = json_extract(item.details, '$.background_task_id')
WHERE item.kind = 'tool' AND task.state IN ('done', 'canceled')
  AND NOT EXISTS (
    SELECT 1 FROM conversation_items AS notified
    WHERE notified.conversation_id = item.conversation_id
      AND notified.client_id = 'agent:background:' || task.id
  )
ORDER BY task.id;

-- name: AgentJob :one
SELECT CAST(json_object('id', j.id, 'title', j.title, 'company', c.name, 'city', j.city,
  'platform', j.platform, 'status', j.status, 'job_type', j.job_type, 'url', j.url,
  'fields', json(j.jd_fields)) AS TEXT) AS data
FROM jobs AS j JOIN companies AS c ON c.id = j.company_id WHERE j.id = ?;

-- name: AgentApps :many
SELECT CAST(json_object('id', id, 'job_id', job_id, 'target_id', target_id,
  'channel', channel, 'status', status, 'applied_at', applied_at) AS TEXT) AS data
FROM applications ORDER BY id DESC LIMIT ?;

-- name: AgentApp :one
SELECT CAST(json_object('id', id, 'job_id', job_id, 'target_id', target_id,
  'resume_version_id', resume_version_id, 'channel', channel, 'status', status,
  'applied_at', applied_at, 'updated_at', updated_at) AS TEXT) AS data
FROM applications WHERE id = ?;

-- name: AgentInterviews :many
SELECT CAST(json_object('id', id, 'application_id', application_id, 'kind', kind,
  'round', round, 'scheduled_at', scheduled_at, 'duration_s', duration_s) AS TEXT) AS data
FROM interviews WHERE sqlc.arg(application_id) = 0 OR application_id = sqlc.arg(application_id)
ORDER BY scheduled_at DESC, id DESC LIMIT sqlc.arg(max_rows);

-- name: AgentMail :many
SELECT CAST(json_object('id', id, 'application_id', application_id, 'received_at', received_at,
  'subject', coalesce(subject, ''), 'kind', coalesce(json_extract(parsed, '$.signal.kind'), ''),
  'company', coalesce(json_extract(parsed, '$.signal.company'), ''),
  'role', coalesce(json_extract(parsed, '$.signal.role'), ''),
  'summary', coalesce(json_extract(parsed, '$.signal.summary'), '')) AS TEXT) AS data
FROM messages
WHERE channel = 'email' AND direction = 'in' AND signal_at IS NOT NULL
  AND coalesce(json_extract(parsed, '$.signal.triage'), '') = ''
  AND (sqlc.arg(application_id) = 0 OR application_id = sqlc.arg(application_id))
ORDER BY received_at DESC, id DESC LIMIT sqlc.arg(max_rows);

-- name: AgentOffers :many
SELECT CAST(json_object('id', id, 'application_id', application_id, 'job_type', job_type,
  'fields', json(fields), 'deadline', deadline, 'decision', decision) AS TEXT) AS data
FROM offers WHERE sqlc.arg(application_id) = 0 OR application_id = sqlc.arg(application_id)
ORDER BY id DESC LIMIT sqlc.arg(max_rows);

-- name: AgentClaims :many
SELECT CAST(json_object('id', c.id, 'code', c.code, 'experience_id', c.experience_id,
  'title', coalesce(c.title, ''), 'text', c.text, 'involvement', c.involvement, 'status', c.status,
  'has_metric', json(CASE WHEN c.has_metric != 0 THEN 'true' ELSE 'false' END),
  'backed', json(CASE WHEN c.has_metric != 0 AND EXISTS (
    SELECT 1 FROM claim_sources AS s WHERE s.claim_id = c.id AND s.kind IN ('upload', 'github')
  ) THEN 'true' ELSE 'false' END)) AS TEXT) AS data
FROM claims AS c WHERE c.status = 'confirmed' ORDER BY c.id ASC LIMIT ?;

-- name: AgentTasks :many
SELECT CAST(json_object('id', id, 'kind', kind, 'state', state,
  'next_run_at', next_run_at, 'updated_at', updated_at) AS TEXT) AS data
FROM tasks ORDER BY id DESC LIMIT ?;
