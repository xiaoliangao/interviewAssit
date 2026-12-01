-- name: LibraryApplication :one
SELECT a.id, a.target_id, a.status, a.applied_at, a.resume_version_id, j.company_id, j.title AS role, c.name AS company,
       EXISTS (SELECT 1 FROM settings WHERE key = 'library.stopped.' || a.target_id) AS stopped
FROM applications a JOIN jobs j ON j.id = a.job_id JOIN companies c ON c.id = j.company_id
WHERE a.id = ?;

-- name: LibraryScheduleTargets :many
SELECT id FROM targets
WHERE archived_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM settings WHERE key = 'library.stopped.' || targets.id)
  AND NOT EXISTS (SELECT 1 FROM schedules WHERE task_kind = 'library.daily'
    AND json_extract(params, '$.target_id') = targets.id)
ORDER BY id;

-- name: LibraryNewApplications :many
SELECT a.id FROM applications a JOIN targets t ON t.id = a.target_id
WHERE a.target_id = sqlc.arg(target_id) AND t.archived_at IS NULL
  AND a.status NOT IN ('draft','greeted') AND (a.applied_at IS NOT NULL OR a.status <> 'closed')
  AND NOT EXISTS (SELECT 1 FROM settings WHERE key = 'library.stopped.' || a.target_id)
  AND NOT EXISTS (SELECT 1 FROM tasks WHERE kind = 'library.collect'
    AND idempotency_key = 'library.initial:' || a.id)
ORDER BY a.applied_at, a.id;

-- name: LibraryActiveCollection :many
SELECT id FROM tasks WHERE kind = 'library.collect' AND state IN ('queued','running')
  AND json_extract(params, '$.application_id') = CAST(sqlc.arg(application_id) AS INTEGER)
ORDER BY id DESC;

-- name: LibraryPendingCollections :many
SELECT tasks.id, companies.name AS company, jobs.title AS role
FROM tasks
JOIN applications ON applications.id = json_extract(tasks.params, '$.application_id')
JOIN jobs ON jobs.id = applications.job_id JOIN companies ON companies.id = jobs.company_id
WHERE tasks.kind = 'library.collect' AND tasks.state IN ('queued','running','waiting_user')
  AND applications.target_id = sqlc.arg(target_id)
ORDER BY tasks.id;

-- name: LibraryEnabledSchedules :many
SELECT id FROM schedules WHERE task_kind = 'library.daily' AND enabled = 1
  AND json_extract(params, '$.target_id') = CAST(sqlc.arg(target_id) AS INTEGER)
ORDER BY id;

-- name: LibraryDisableSchedules :many
UPDATE schedules SET enabled = 0, updated_at = sqlc.arg(now_ms)
WHERE task_kind = 'library.daily' AND enabled = 1
  AND json_extract(params, '$.target_id') = CAST(sqlc.arg(target_id) AS INTEGER)
RETURNING id;

-- name: LibraryCancelTasks :many
UPDATE tasks SET state = 'canceled', lease_until = NULL, updated_at = sqlc.arg(now_ms)
WHERE kind IN ('library.collect','library.daily') AND state IN ('queued','running','waiting_user')
  AND json_extract(params, '$.target_id') = CAST(sqlc.arg(target_id) AS INTEGER)
RETURNING id;

-- name: LibrarySetMarker :exec
INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
ON CONFLICT(key) DO NOTHING;

-- name: LibraryMarker :one
SELECT value FROM settings WHERE key = ?;

-- name: LibraryPublicByURL :one
SELECT id FROM mianjing WHERE url = ? AND origin = 'public';

-- name: LibraryPublicSeen :one
SELECT EXISTS (SELECT 1 FROM mianjing m WHERE m.url = sqlc.arg(url) AND m.origin = 'public'
  AND ((m.company_id = sqlc.arg(company_id) AND m.role = sqlc.arg(role))
    OR EXISTS (SELECT 1 FROM question_sources s JOIN questions q ON q.id = s.question_id
      WHERE s.mianjing_id = m.id AND q.company_id = sqlc.arg(company_id) AND q.role = sqlc.arg(role))));

-- name: LibraryInsertPublic :one
INSERT INTO mianjing (company_id, role, url, site, summary, published_at, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(url) DO NOTHING RETURNING id;

-- name: LibraryInsertPersonal :one
INSERT INTO mianjing (company_id, role, url, site, summary, origin, application_id, body, created_at)
VALUES (?, ?, ?, ?, ?, 'personal', ?, ?, ?)
ON CONFLICT(url) DO NOTHING RETURNING id;

-- name: LibraryPersonalByURL :one
SELECT id FROM mianjing WHERE origin = 'personal' AND url = ? AND application_id = ?;

-- name: LibraryPersonalNotes :many
SELECT id, summary, body, created_at FROM mianjing
WHERE origin = 'personal' AND application_id = ? ORDER BY created_at DESC, id DESC;

-- name: LibraryPublicCount :one
SELECT count(*) FROM mianjing m WHERE m.origin = 'public'
  AND COALESCE(m.published_at, m.created_at) >= CAST(sqlc.arg(since) AS INTEGER)
  AND ((m.company_id = sqlc.arg(company_id) AND m.role = sqlc.arg(role))
    OR EXISTS (SELECT 1 FROM question_sources s JOIN questions q ON q.id = s.question_id
      WHERE s.mianjing_id = m.id AND q.company_id = sqlc.arg(company_id) AND q.role = sqlc.arg(role)));

-- name: LibraryApplicationQuestions :many
SELECT q.*, CAST(max(1, q.mentions - (
  SELECT count(*) FROM question_sources s JOIN mianjing m ON m.id = s.mianjing_id
  WHERE s.question_id = q.id AND m.origin = 'personal' AND m.application_id IS NOT sqlc.arg(application_id)
)) AS INTEGER) AS scoped_mentions
FROM questions q
WHERE q.company_id = CAST(sqlc.arg(company_id) AS INTEGER) AND q.role = CAST(sqlc.arg(role) AS TEXT)
  AND (NOT EXISTS (SELECT 1 FROM question_sources s WHERE s.question_id = q.id)
    OR EXISTS (SELECT 1 FROM question_sources s JOIN mianjing m ON m.id = s.mianjing_id
      WHERE s.question_id = q.id AND (m.origin = 'public' OR m.application_id = sqlc.arg(application_id))))
ORDER BY scoped_mentions DESC, q.last_seen_at DESC, q.id
LIMIT sqlc.arg(max_rows);

-- name: LibraryQuestions :many
SELECT * FROM questions
WHERE (CAST(sqlc.arg(kind) AS TEXT) = '' OR kind = sqlc.arg(kind))
  AND (CAST(sqlc.arg(search) AS TEXT) = '' OR instr(lower(text), lower(sqlc.arg(search))) > 0)
ORDER BY mentions DESC, last_seen_at DESC, id
LIMIT sqlc.arg(max_rows) OFFSET sqlc.arg(skip_rows);

-- name: LibraryQuestion :one
SELECT * FROM questions WHERE id = ?;

-- name: LibraryQuestionNotes :many
SELECT m.id, m.url, m.site, m.summary, m.origin, m.application_id, m.created_at, m.published_at,
       companies.name AS company, m.role
FROM question_sources s JOIN mianjing m ON m.id = s.mianjing_id JOIN companies ON companies.id = m.company_id
WHERE s.question_id = sqlc.arg(question_id)
  AND (CAST(sqlc.arg(application_id) AS INTEGER) = 0 OR m.origin = 'public' OR m.application_id = sqlc.arg(application_id))
ORDER BY COALESCE(m.published_at, m.created_at) DESC, m.id DESC;

-- name: LibraryClaimContext :many
SELECT c.id, c.code, COALESCE(c.title, '') AS title, c.text FROM claims c
WHERE c.status = 'confirmed' AND (
  CAST(sqlc.arg(resume_version_id) AS INTEGER) = 0 OR c.id IN (
    SELECT CAST(j.value AS INTEGER) FROM resume_versions r, json_each(r.content, '$.claim_ids') j
    WHERE r.id = sqlc.arg(resume_version_id)
  )
)
ORDER BY c.id;

-- name: LibraryQuestionClaims :many
SELECT c.id, c.code, COALESCE(c.title, '') AS title, e.id AS experience_id, e.title AS experience_title,
       COALESCE(e.org, '') AS experience_org, e.kind AS experience_kind,
       (SELECT count(*) FROM resume_versions r WHERE EXISTS (
         SELECT 1 FROM json_each(r.content, '$.claim_ids') j WHERE CAST(j.value AS INTEGER) = c.id
       )) AS resume_uses
FROM question_claims s JOIN claims c ON c.id = s.claim_id JOIN experiences e ON e.id = c.experience_id
WHERE s.question_id = ? ORDER BY c.id;

-- name: LibraryLinkClaim :exec
INSERT INTO question_claims (question_id, claim_id)
SELECT CAST(sqlc.arg(question_id) AS INTEGER), id FROM claims
WHERE code = sqlc.arg(code) AND status = 'confirmed'
ON CONFLICT DO NOTHING;

-- name: LibraryClearClaims :exec
DELETE FROM question_claims WHERE question_id = ?;

-- name: LibraryInsertQuestion :one
INSERT INTO questions (company_id, role, kind, text, origin, answer, sources, last_seen_at, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, sqlc.arg(now_ms), sqlc.arg(now_ms), sqlc.arg(now_ms))
RETURNING id;

-- name: LibraryLinkQuestionNote :execrows
INSERT INTO question_sources (question_id, mianjing_id) VALUES (?, ?) ON CONFLICT DO NOTHING;

-- name: LibraryMentionQuestion :exec
UPDATE questions SET mentions = mentions + 1, answer = COALESCE(answer, sqlc.narg(answer)),
    last_seen_at = max(last_seen_at, sqlc.arg(now_ms)), updated_at = sqlc.arg(now_ms)
WHERE id = sqlc.arg(id);

-- name: LibraryUpdateQuestion :exec
UPDATE questions SET kind = ?, text = ?, answer = ?, sources = ?, updated_at = ? WHERE id = ?;

-- name: LibraryDeleteQuestion :execrows
DELETE FROM questions WHERE id = ?;

-- name: LibraryMarkQuestionWeak :execrows
UPDATE questions SET weak_at = ?, updated_at = ? WHERE id = ?;

-- name: LibraryAnswerCitations :many
SELECT url, id FROM web_citations
WHERE conversation_id = sqlc.arg(conversation_id) AND task_id = sqlc.arg(task_id)
  AND id IN (SELECT value FROM json_each(CAST(sqlc.arg(ids) AS TEXT)))
ORDER BY id;

-- name: LibraryApplicationRows :many
WITH listed AS (
  SELECT a.id, a.target_id, a.status, a.applied_at, j.company_id, j.title AS role, c.name AS company,
    EXISTS (SELECT 1 FROM tasks WHERE kind = 'library.collect' AND state IN ('queued','running')
      AND json_extract(params, '$.application_id') = a.id) AS collecting,
    CAST(COALESCE((
      SELECT min(at) FROM (
        SELECT i.scheduled_at AS at FROM interviews i WHERE i.application_id = a.id AND i.kind = 'real'
          AND i.ended_at IS NULL AND i.scheduled_at >= sqlc.arg(now_ms)
        UNION ALL
        SELECT ag.starts_at AS at FROM agenda_items ag WHERE ag.application_id = a.id AND ag.kind = 'interview'
          AND ag.done_at IS NULL AND ag.starts_at >= sqlc.arg(now_ms)
          AND NOT EXISTS (SELECT 1 FROM interviews i WHERE i.id = ag.interview_id AND i.ended_at IS NOT NULL)
      )
    ), 0) AS INTEGER) AS next_interview_at
  FROM applications a JOIN jobs j ON j.id = a.job_id JOIN companies c ON c.id = j.company_id
  WHERE a.status NOT IN ('draft','greeted') AND (a.applied_at IS NOT NULL OR a.status <> 'closed')
    AND (CAST(sqlc.arg(target_id) AS INTEGER) = 0 OR a.target_id = sqlc.arg(target_id))
)
SELECT id, target_id, status, applied_at, company_id, role, company, collecting, next_interview_at
FROM listed ORDER BY next_interview_at = 0, next_interview_at, applied_at DESC, id DESC;

-- name: LibraryRecaps :many
SELECT id, round, scheduled_at, recap FROM interviews
WHERE application_id = ? AND kind = 'real' AND recap IS NOT NULL ORDER BY scheduled_at DESC, id DESC;

-- name: LibraryExistingFlow :one
SELECT CAST(json_extract(b.content, '$.library.first_round_flow') AS TEXT) AS flow,
       CAST(COALESCE(json_extract(b.content, '$.library.first_round_flow_public'), 0) AS INTEGER) AS public,
       CAST(COALESCE(json_extract(b.content, '$.library.flow_model'), '') AS TEXT) AS flow_model,
       CAST(COALESCE(json_extract(b.content, '$.library.flow_prompt_version'), '') AS TEXT) AS flow_prompt_version,
       CAST(a.id = sqlc.arg(application_id) AS INTEGER) AS priority
FROM application_briefs b JOIN applications a ON a.id = b.application_id JOIN jobs j ON j.id = a.job_id
WHERE (a.id = sqlc.arg(application_id) OR (j.company_id = sqlc.arg(company_id) AND j.title = sqlc.arg(role)
    AND json_extract(b.content, '$.library.first_round_flow_public') = 1))
  AND json_array_length(b.content, '$.library.first_round_flow') > 0
ORDER BY priority DESC, b.updated_at DESC, a.id DESC LIMIT 1;

-- name: LibraryWriteBrief :execrows
INSERT INTO application_briefs (application_id, content, model, prompt_version, updated_at)
VALUES (sqlc.arg(application_id), json_set('{}', '$.library', json(sqlc.arg(library_json))),
        sqlc.arg(model), sqlc.arg(prompt_version), sqlc.arg(now_ms))
ON CONFLICT(application_id) DO UPDATE SET
  content = json_set(application_briefs.content, '$.library', json(json_extract(excluded.content, '$.library'))),
  updated_at = max(application_briefs.updated_at, excluded.updated_at)
WHERE json_extract(application_briefs.content, '$.library') IS NOT json_extract(excluded.content, '$.library');

-- name: LibraryAllQuestionGroups :many
SELECT kind, count(*) AS total FROM questions GROUP BY kind;

-- name: LibraryAnswerSource :one
SELECT title, excerpt, created_at FROM web_citations WHERE id = ? AND url = ?;

-- name: LibraryAbilityMentions :many
SELECT m.id AS note_id, q.id AS question_id, q.text,
       q.company_id, q.role, m.company_id AS note_company_id, m.role AS note_role, m.application_id
FROM question_sources qs
JOIN questions q ON q.id = qs.question_id
JOIN mianjing m ON m.id = qs.mianjing_id
WHERE q.origin = 'mianjing'
  AND COALESCE(m.published_at, m.created_at) BETWEEN CAST(sqlc.arg(since) AS INTEGER) AND CAST(sqlc.arg(now_ms) AS INTEGER)
  AND ((m.origin = 'personal' AND EXISTS (
    SELECT 1 FROM applications a WHERE a.id = m.application_id AND a.target_id = sqlc.arg(target_id)
      AND a.status NOT IN ('draft','greeted') AND (a.applied_at IS NOT NULL OR a.status <> 'closed')
  )) OR (m.origin = 'public' AND EXISTS (
    SELECT 1 FROM applications a JOIN jobs j ON j.id = a.job_id
    WHERE a.target_id = sqlc.arg(target_id) AND a.status NOT IN ('draft','greeted')
      AND (a.applied_at IS NOT NULL OR a.status <> 'closed')
      AND ((j.company_id = q.company_id AND j.title = q.role) OR (j.company_id = m.company_id AND j.title = m.role))
  )))
ORDER BY m.id, q.id;

-- name: LibraryAbilityPracticeQuestions :many
SELECT id, text, weak_at, last_seen_at
FROM questions
ORDER BY id;
