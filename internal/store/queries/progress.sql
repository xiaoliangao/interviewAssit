-- name: ProgressMessage :one
SELECT * FROM messages WHERE id = ?;

-- name: ProgressThreadApps :many
SELECT DISTINCT application_id FROM messages
WHERE channel = sqlc.arg(channel) AND thread_key = sqlc.arg(thread_key)
  AND account_id IS sqlc.narg(account_id) AND application_id IS NOT NULL
ORDER BY application_id;

-- name: ProgressMarkSignal :exec
UPDATE messages SET parsed = json_set(CASE WHEN json_type(parsed) = 'object' THEN parsed ELSE '{}' END,
                      '$.signal', json(sqlc.arg(parsed))), signal_at = sqlc.arg(now_ms)
WHERE id = sqlc.arg(id) AND signal_at IS NULL;

-- name: ProgressAttachMessage :exec
UPDATE messages SET application_id = sqlc.arg(application_id) WHERE id = sqlc.arg(id);

-- name: ProgressTakeNotice :execrows
UPDATE messages SET notified_at = sqlc.arg(now_ms)
WHERE id = sqlc.arg(id) AND notified_at IS NULL;

-- name: ProgressApplicationDetails :many
SELECT sqlc.embed(applications), jobs.title, jobs.url, companies.name AS company, companies.aliases, companies.careers_url
FROM applications JOIN jobs ON jobs.id = applications.job_id
JOIN companies ON companies.id = jobs.company_id
ORDER BY applications.updated_at DESC, applications.id DESC;

-- name: ProgressAppendEvent :one
INSERT INTO app_events (application_id, from_status, to_status, basis, message_id, quote, confirmed_at, created_at)
VALUES (sqlc.arg(application_id), sqlc.narg(from_status), sqlc.arg(to_status), sqlc.arg(basis),
        sqlc.narg(message_id), sqlc.narg(quote), sqlc.arg(now_ms), sqlc.arg(now_ms))
RETURNING id;

-- name: ProgressStale :many
SELECT applications.id, applications.applied_at, applications.updated_at, jobs.title, companies.name AS company
FROM applications JOIN jobs ON jobs.id = applications.job_id
JOIN companies ON companies.id = jobs.company_id
WHERE applications.status = 'applied' AND applications.applied_at <= sqlc.arg(cutoff)
  AND NOT EXISTS (
    SELECT 1 FROM app_events AS event
    WHERE event.application_id = applications.id AND event.created_at >= applications.applied_at
      AND event.id IS NOT (
        SELECT initial.id FROM app_events AS initial
        WHERE initial.application_id = applications.id AND initial.created_at >= applications.applied_at
          AND initial.to_status = 'applied' AND coalesce(initial.from_status, '') <> 'applied'
        ORDER BY initial.created_at, initial.id LIMIT 1
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM messages AS incoming
    WHERE incoming.direction = 'in' AND incoming.received_at >= applications.applied_at
      AND (incoming.application_id = applications.id OR (
        incoming.application_id IS NULL AND EXISTS (
          SELECT 1 FROM messages AS attached WHERE attached.application_id = applications.id
            AND attached.channel = incoming.channel AND attached.thread_key = incoming.thread_key
            AND attached.account_id IS incoming.account_id
        )
      ))
      AND NOT EXISTS (
        SELECT 1 FROM json_each(incoming.flags) WHERE value IN ('auto_reply', 'greeting_receipt', 'peer_read')
      )
  )
ORDER BY applications.id;

-- name: ProgressProposalByKey :one
SELECT id FROM proposals
WHERE kind = sqlc.arg(kind) AND json_extract(items, '$.dedupe_key') = sqlc.arg(dedupe_key)
ORDER BY id DESC LIMIT 1;

-- name: ProgressInsertInterview :one
INSERT INTO interviews (application_id, kind, round, scheduled_at, duration_s, meta, created_at, updated_at)
VALUES (sqlc.arg(application_id), sqlc.arg(kind), sqlc.narg(round), sqlc.narg(scheduled_at),
        sqlc.narg(duration_s), sqlc.narg(meta), sqlc.arg(now_ms), sqlc.arg(now_ms))
RETURNING id;

-- name: ProgressUpdateInterviewTime :exec
UPDATE interviews SET scheduled_at = sqlc.arg(starts_at), duration_s = sqlc.narg(duration_s),
    updated_at = max(updated_at + 1, sqlc.arg(now_ms))
WHERE id = sqlc.arg(id) AND kind IN ('real', 'assessment');

-- name: ProgressAgendaInsert :one
INSERT INTO agenda_items (kind, title, starts_at, ends_at, all_day, application_id, job_id, interview_id, source_event_id,
                          remind_before_s, created_at, updated_at)
VALUES (sqlc.arg(kind), sqlc.arg(title), sqlc.arg(starts_at), sqlc.narg(ends_at), sqlc.arg(all_day),
        sqlc.narg(application_id), sqlc.narg(job_id), sqlc.narg(interview_id), sqlc.narg(source_event_id),
        sqlc.narg(remind_before_s), sqlc.arg(now_ms), sqlc.arg(now_ms))
RETURNING *;

-- name: ProgressAgendaUpdate :one
UPDATE agenda_items
SET title = sqlc.arg(title), starts_at = sqlc.arg(starts_at), ends_at = sqlc.narg(ends_at), all_day = sqlc.arg(all_day),
    job_id = sqlc.narg(job_id), interview_id = sqlc.narg(interview_id), source_event_id = sqlc.narg(source_event_id),
    reminded_at = CASE WHEN starts_at <> sqlc.arg(starts_at) THEN NULL ELSE reminded_at END,
    remind_before_s = sqlc.narg(remind_before_s), updated_at = max(updated_at + 1, sqlc.arg(now_ms))
WHERE id = sqlc.arg(id)
RETURNING *;

-- name: ProgressAgendaBySource :one
SELECT agenda_items.* FROM agenda_items
JOIN settings ON settings.key = 'agenda.source.' || agenda_items.id
WHERE agenda_items.kind = sqlc.arg(kind)
  AND agenda_items.application_id IS sqlc.narg(application_id)
  AND json_extract(settings.value, '$.identity') = sqlc.arg(identity)
ORDER BY agenda_items.id LIMIT 1;

-- name: ProgressAgendaItem :one
SELECT * FROM agenda_items WHERE id = ?;

-- name: ProgressAgendaRange :many
SELECT * FROM agenda_items
WHERE starts_at < sqlc.arg(end_ms)
  AND (starts_at >= sqlc.arg(start_ms) OR ends_at > sqlc.arg(start_ms))
ORDER BY starts_at, id;

-- name: ProgressAgendaDone :execrows
UPDATE agenda_items SET done_at = sqlc.narg(done_at), updated_at = max(updated_at + 1, sqlc.arg(now_ms))
WHERE id = sqlc.arg(id) AND done_at IS NOT sqlc.narg(done_at);

-- name: ProgressAgendaDelete :execrows
DELETE FROM agenda_items WHERE id = ?;

-- name: ProgressDeleteSetting :exec
DELETE FROM settings WHERE key = ?;

-- name: ProgressEligibleDeadlines :many
SELECT jobs.id, jobs.deadline, jobs.title, companies.name AS company
FROM jobs JOIN companies ON companies.id = jobs.company_id
WHERE jobs.deadline IS NOT NULL AND jobs.status IN ('open', 'expired')
AND (jobs.starred_at IS NOT NULL OR EXISTS (
    SELECT 1 FROM applications WHERE applications.job_id = jobs.id AND applications.status = 'draft'
))
ORDER BY jobs.id;

-- name: ProgressJobDeadlineAgenda :many
SELECT agenda_items.* FROM agenda_items JOIN settings ON settings.key = 'agenda.source.' || agenda_items.id
WHERE agenda_items.kind = 'deadline' AND json_extract(settings.value, '$.source.kind') = 'job';

-- name: ProgressDueReminders :many
SELECT * FROM agenda_items
WHERE done_at IS NULL AND reminded_at IS NULL AND remind_before_s > 0
  AND starts_at > sqlc.arg(now_ms) AND starts_at - remind_before_s * 1000 <= sqlc.arg(now_ms)
ORDER BY starts_at, id;

-- name: ProgressMarkReminder :exec
UPDATE agenda_items SET reminded_at = sqlc.arg(now_ms) WHERE id = sqlc.arg(id);

-- name: ProgressShieldAgenda :many
SELECT agenda_items.id, agenda_items.title, agenda_items.starts_at, agenda_items.ends_at,
       agenda_items.interview_id, interviews.kind AS interview_kind
FROM agenda_items LEFT JOIN interviews ON interviews.id = agenda_items.interview_id
WHERE ends_at IS NOT NULL AND ends_at > sqlc.arg(now_ms) AND starts_at <= sqlc.arg(now_ms)
  AND done_at IS NULL AND all_day = 0 AND (
    (agenda_items.kind = 'interview' AND interviews.kind = 'real')
    OR (agenda_items.kind = 'assessment' AND (interviews.id IS NULL OR interviews.kind = 'assessment'))
  )
  AND NOT EXISTS (
    SELECT 1 FROM settings WHERE key = 'progress.agenda_shield.' || agenda_items.id AND value = 'false'
  )
ORDER BY starts_at, agenda_items.id;

-- name: ProgressInterviewKind :one
SELECT kind FROM interviews WHERE id = ?;

-- name: ProgressEvent :one
SELECT * FROM app_events WHERE id = ?;
