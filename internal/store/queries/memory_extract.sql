-- name: ExtractCursor :one
SELECT memory_cursor FROM conversations WHERE id = ?;

-- name: AdvanceExtractCursor :execrows
UPDATE conversations SET memory_cursor = sqlc.arg(end_id)
WHERE id = sqlc.arg(conversation_id)
  AND (memory_cursor IS NULL OR memory_cursor < sqlc.arg(end_id));

-- name: PromoteExtractTask :execrows
UPDATE tasks SET params = sqlc.arg(params),
                 next_run_at = min(next_run_at, CAST(sqlc.arg(run_at) AS INTEGER)),
                 updated_at = sqlc.arg(now_ms)
WHERE id = sqlc.arg(id) AND state = 'queued' AND kind = 'memory.extract'
  AND COALESCE(json_extract(params, '$.immediate'), 0) = 0;

-- name: ExtractTargets :many
SELECT id, name FROM targets WHERE archived_at IS NULL ORDER BY id;

-- name: ExtractCandidateEvidence :many
SELECT entry.fact_id, item.id AS item_id, item.conversation_id
FROM memories AS candidate
JOIN memory_evidence AS entry ON entry.fact_id = candidate.fact_id
LEFT JOIN conversation_items AS item ON entry.source_kind = 'conversation_item'
  AND item.id = CAST(substr(entry.source_ref, length('conversation_items/') + 1) AS INTEGER)
  AND entry.source_ref = 'conversation_items/' || item.id
WHERE candidate.status = 'candidate' AND candidate.superseded_at IS NULL
  AND EXISTS (
    SELECT 1
    FROM memory_evidence AS evidence
    JOIN conversation_items AS origin
      ON origin.id = CAST(substr(evidence.source_ref, length('conversation_items/') + 1) AS INTEGER)
      AND evidence.source_ref = 'conversation_items/' || origin.id
    WHERE evidence.fact_id = candidate.fact_id AND evidence.source_kind = 'conversation_item'
      AND origin.conversation_id = sqlc.arg(conversation_id)
  )
ORDER BY entry.fact_id, entry.id;
