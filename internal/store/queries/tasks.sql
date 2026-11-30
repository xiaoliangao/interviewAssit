-- name: EnqueueTask :one
INSERT INTO tasks (kind, platform, params, state, next_run_at, schedule_id, trace_id, idempotency_key, created_at, updated_at)
SELECT sqlc.arg(kind), sqlc.narg(platform), sqlc.arg(params), 'queued', sqlc.arg(next_run_at),
       sqlc.narg(schedule_id), sqlc.arg(trace_id), sqlc.narg(idempotency_key), sqlc.arg(created_at), sqlc.arg(updated_at)
WHERE sqlc.narg(schedule_id) IS NULL OR EXISTS (
    SELECT 1 FROM schedules WHERE id = sqlc.narg(schedule_id) AND enabled = 1
)
ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
RETURNING *;

-- name: TaskByKey :one
SELECT * FROM tasks WHERE idempotency_key = ?;

-- name: TaskByID :one
SELECT * FROM tasks WHERE id = ?;

-- name: RecoverExpiredTasks :many
UPDATE tasks SET state = CASE WHEN EXISTS (
        SELECT 1 FROM outward_actions WHERE task_id = tasks.id AND state IN ('intended', 'clicked', 'unknown')
    ) THEN 'waiting_user' ELSE 'queued' END,
    lease_until = NULL, next_run_at = sqlc.arg(now_ms), updated_at = sqlc.arg(now_ms)
WHERE state = 'running' AND lease_until <= sqlc.arg(now_ms)
RETURNING *;

-- name: LeaseNextTask :one
UPDATE tasks SET state = 'running', lease_until = sqlc.arg(deadline), updated_at = sqlc.arg(now_ms)
WHERE id = (
    SELECT pending.id FROM tasks AS pending
    WHERE pending.state = 'queued' AND pending.next_run_at <= sqlc.arg(now_ms)
      AND COALESCE((SELECT json_extract(value, '$') FROM settings WHERE key = 'tasks.paused_all'), 0) <> 1
      AND NOT EXISTS (
          SELECT 1 FROM json_each((SELECT value FROM settings WHERE key = 'tasks.paused_platforms')) AS paused
          WHERE paused.key = pending.platform OR pending.id IN (
              SELECT value FROM json_each(paused.value, '$.task_ids')
          )
      )
      AND pending.kind NOT IN (
          SELECT value FROM json_each(NULLIF(CAST(sqlc.arg(offline_kinds) AS TEXT), ''))
      )
      AND NOT EXISTS (
          SELECT 1 FROM tasks AS active
          WHERE active.platform = pending.platform AND active.state = 'running'
      )
    ORDER BY pending.next_run_at, pending.id LIMIT 1
)
RETURNING *;

-- name: SuspendTask :one
UPDATE tasks SET state = sqlc.arg(state), lease_until = NULL, next_run_at = sqlc.arg(now_ms),
    last_error = sqlc.narg(last_error), updated_at = sqlc.arg(now_ms)
WHERE id = sqlc.arg(id)
  AND state = 'running' AND lease_until = sqlc.arg(previous_deadline) AND lease_until > sqlc.arg(now_ms)
RETURNING *;

-- name: StatusTasks :many
SELECT * FROM tasks
WHERE state = 'running' OR (state IN ('queued', 'waiting_user') AND EXISTS (
    SELECT 1 FROM json_each((SELECT value FROM settings WHERE key = 'tasks.paused_platforms')) AS paused
    WHERE (paused.key = tasks.platform AND tasks.state = 'queued') OR tasks.id IN (
        SELECT value FROM json_each(paused.value, '$.task_ids')
    )
))
ORDER BY id;

-- name: TaskHasUnknownOutwardAction :one
SELECT EXISTS (SELECT 1 FROM outward_actions WHERE task_id = sqlc.arg(task_id) AND state = 'unknown');

-- name: ResumeStructureTasks :many
UPDATE tasks SET state = 'queued', lease_until = NULL, last_error = NULL,
    next_run_at = sqlc.arg(now_ms), updated_at = sqlc.arg(now_ms)
WHERE state = 'waiting_user' AND last_error = sqlc.narg(last_error)
  AND id IN (SELECT value FROM json_each(CAST(sqlc.arg(task_ids) AS TEXT)))
RETURNING id;

-- name: InitTaskIntervals :execrows
INSERT INTO settings(key, value, updated_at) VALUES ('tasks.platform_intervals', sqlc.arg(value), sqlc.arg(now_ms))
ON CONFLICT (key) DO NOTHING;

-- name: RenewTask :one
UPDATE tasks SET lease_until = sqlc.arg(deadline), updated_at = sqlc.arg(now_ms)
WHERE id = sqlc.arg(id)
  AND state = 'running' AND lease_until = sqlc.arg(previous_deadline) AND lease_until > sqlc.arg(now_ms)
RETURNING lease_until;

-- name: FinishTask :one
UPDATE tasks SET state = sqlc.arg(state), attempts = attempts + 1, lease_until = NULL,
    next_run_at = sqlc.arg(next_run_at), last_error = sqlc.narg(last_error), updated_at = sqlc.arg(now_ms)
WHERE id = sqlc.arg(id)
  AND state = 'running' AND lease_until = sqlc.arg(previous_deadline) AND lease_until > sqlc.arg(now_ms)
RETURNING *;

-- name: ResumeTask :one
UPDATE tasks SET state = 'queued', attempts = 0, last_error = NULL, next_run_at = sqlc.arg(now_ms), updated_at = sqlc.arg(now_ms)
WHERE tasks.id = sqlc.arg(id) AND tasks.state = 'waiting_user'
  AND NOT EXISTS (
      SELECT 1 FROM outward_actions WHERE task_id = tasks.id AND state IN ('intended', 'clicked', 'unknown')
  )
RETURNING *;

-- name: CancelTask :one
UPDATE tasks SET state = 'canceled', updated_at = sqlc.arg(now_ms)
WHERE id = sqlc.arg(id) AND state = 'queued'
RETURNING *;

-- name: EnabledSchedules :many
SELECT * FROM schedules WHERE enabled = 1 ORDER BY id;

-- name: InsertSchedule :one
INSERT INTO schedules (rule, task_kind, params, created_at, updated_at)
VALUES (?, ?, ?, ?, ?)
RETURNING *;

-- name: ScheduleByKind :one
SELECT * FROM schedules WHERE task_kind = ? ORDER BY id LIMIT 1;

-- name: SetScheduleEnabled :one
UPDATE schedules SET enabled = sqlc.arg(enabled), updated_at = sqlc.arg(now_ms)
WHERE id = sqlc.arg(id)
RETURNING *;

-- name: LatestScheduledTask :one
SELECT * FROM tasks WHERE schedule_id = ? ORDER BY id DESC LIMIT 1;
