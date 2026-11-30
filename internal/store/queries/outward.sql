-- name: OutwardActionByID :one
SELECT * FROM outward_actions WHERE id = ?;

-- name: ClaimOutwardAction :one
UPDATE outward_actions
SET task_id = sqlc.arg(task_id),
    trace_id = (SELECT trace_id FROM tasks WHERE tasks.id = sqlc.arg(task_id)),
    updated_at = sqlc.arg(now_ms)
WHERE outward_actions.id = sqlc.arg(id) AND outward_actions.state = 'intended' AND outward_actions.task_id IS NULL
  AND EXISTS (
      SELECT 1 FROM tasks WHERE tasks.id = sqlc.arg(task_id)
        AND state = 'running' AND lease_until > sqlc.arg(now_ms)
  )
RETURNING *;

-- name: TransitionOutwardAction :one
UPDATE outward_actions SET state = sqlc.arg(state), receipt = sqlc.narg(receipt), updated_at = sqlc.arg(now_ms)
WHERE id = sqlc.arg(id) AND state = sqlc.arg(from_state)
RETURNING *;

-- name: WaitForOutwardReview :execrows
UPDATE tasks SET state = 'waiting_user', lease_until = NULL, last_error = sqlc.narg(last_error),
    updated_at = sqlc.arg(now_ms)
WHERE id = sqlc.arg(id) AND state = 'running';

-- name: CancelReviewedOutwardTask :execrows
UPDATE tasks SET state = 'canceled', updated_at = sqlc.arg(now_ms)
WHERE id = sqlc.arg(id) AND state = 'waiting_user';

-- name: RecoverOutwardActions :many
UPDATE outward_actions SET state = 'unknown', updated_at = sqlc.arg(now_ms)
WHERE state IN ('intended', 'clicked') AND EXISTS (
    SELECT 1 FROM tasks WHERE tasks.id = outward_actions.task_id AND tasks.state = 'waiting_user'
)
RETURNING *;

-- name: MissingOutwardCards :many
SELECT * FROM outward_actions AS a
WHERE a.state = 'unknown' AND a.task_id IS NOT NULL
  AND (CAST(sqlc.arg(action_id) AS INTEGER) = 0 OR a.id = sqlc.arg(action_id))
  AND NOT EXISTS (
    SELECT 1 FROM proposals WHERE kind = 'outward.unknown'
    AND json_extract(items, '$.dedupe_key') = ('outward.unknown:' || a.id)
  )
ORDER BY a.id;

-- name: HasPlatformPauseCard :one
SELECT EXISTS (
    SELECT 1 FROM proposals WHERE kind = sqlc.arg(kind)
    AND json_extract(items, '$.dedupe_key') = sqlc.arg(dedupe_key)
);
