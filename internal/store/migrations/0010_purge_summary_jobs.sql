-- +goose Up
-- 先固定本次清理的编号，评分记录、任务批次和岗位在同一个事务内使用同一份清单。
CREATE TEMP TABLE purge_summary_jobs (id INTEGER PRIMARY KEY);
INSERT INTO purge_summary_jobs
SELECT j.id FROM jobs j
WHERE j.platform = 'boss' AND j.source = 'collect' AND j.jd_text IS NULL
  AND j.status = 'open' AND j.starred_at IS NULL AND j.greeted_at IS NULL AND j.reply_state IS NULL
  AND NOT EXISTS (SELECT 1 FROM job_marks WHERE platform = j.platform AND external_id = j.external_id)
  AND NOT EXISTS (SELECT 1 FROM applications WHERE job_id = j.id)
  AND NOT EXISTS (SELECT 1 FROM resume_versions WHERE job_id = j.id)
  AND NOT EXISTS (SELECT 1 FROM agenda_items WHERE job_id = j.id)
  AND NOT EXISTS (SELECT 1 FROM outward_actions
                  WHERE target_ref IN ('jobs/' || j.id, 'greeting-images/' || j.id, 'job:' || j.id));

-- 只改可识别的显式评分列表。运行中的任务或旧格式参数按业务引用保留。
CREATE TEMP VIEW purge_rank_inputs AS
SELECT id, params FROM tasks
WHERE kind = 'rank.score' AND state <> 'running' AND json_type(params, '$.job_ids') = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(params, '$.job_ids') WHERE type <> 'integer');

-- 普通 JSON 编号只在有岗位语义的字段里匹配。草稿、发送请求、日程来源和方向推荐都存在 settings。
-- 卡片也保留历史引用：已处理的岗位动态卡可以重开，对外动作可通过 proposal_id 回查条目。
WITH tool_calls AS (
    SELECT c.id AS response_id, json_extract(part.value, '$.tool_call.id') AS call_id,
           json_extract(part.value, '$.tool_call.name') AS name, json_extract(part.value, '$.tool_call.arguments') AS args
    FROM conversation_items c, json_each(c.content, '$.parts') part
    WHERE c.kind = 'assistant' AND part.type = 'object' AND json_extract(part.value, '$.tool_call.id') IS NOT NULL
), documents(doc) AS (
    SELECT items FROM proposals
    UNION ALL SELECT value FROM settings
    UNION ALL SELECT receipt FROM outward_actions WHERE receipt IS NOT NULL
    UNION ALL SELECT params FROM schedules
    UNION ALL SELECT CASE WHEN id IN (SELECT id FROM purge_rank_inputs)
                          THEN json_remove(params, '$.job_ids') ELSE params END FROM tasks
    UNION ALL SELECT parsed FROM messages WHERE parsed IS NOT NULL
    UNION ALL SELECT content FROM conversation_items WHERE kind = 'compaction'
    UNION ALL SELECT details FROM conversation_items WHERE kind = 'tool'
    UNION ALL SELECT args FROM tool_calls WHERE json_valid(args)
), ids_from_json(ids) AS (
    SELECT CASE
        WHEN field.key IN ('job_id','jobId') AND field.type IN ('integer','text') THEN json_array(field.atom)
        WHEN field.type = 'array' AND (field.key IN ('job_ids','jobIds') OR field.fullkey = '$.records.jobs') THEN field.value
        WHEN field.type = 'text' AND field.atom GLOB 'jobs/*' THEN json_array(substr(field.atom, 6))
        WHEN field.type = 'text' AND field.atom GLOB 'greeting-images/*' THEN json_array(substr(field.atom, 17))
        WHEN field.type = 'text' AND field.atom GLOB 'job:*' THEN json_array(substr(field.atom, 5))
        WHEN field.key = 'kind' AND field.atom = 'job' THEN json_array(json_extract(doc, field.path || '.id'))
    END
    FROM documents, json_tree(doc) field
), referenced(id) AS (
    SELECT v.value FROM ids_from_json, json_each(ids) v WHERE v.type IN ('integer','text')
    UNION ALL
    SELECT json_extract(args, '$.id') FROM tool_calls WHERE name = 'jobs.get' AND json_valid(args)
    UNION ALL
    SELECT json_extract(item.value, '$.id')
    FROM tool_calls c JOIN conversation_items r ON r.kind = 'tool'
      AND json_extract(r.details, '$.response_id') = c.response_id AND json_extract(r.details, '$.call_id') = c.call_id,
      json_each(r.details, '$.data') item
    WHERE c.name = 'jobs.search' AND item.type = 'object'
)
DELETE FROM purge_summary_jobs WHERE id IN (SELECT id FROM referenced);

-- 显式批次的空列表会触发全库重算。只处理确有删项的批次，并取消已清空的待跑批次。
CREATE TEMP TABLE purge_rank_batches (task_id INTEGER PRIMARY KEY, remaining TEXT NOT NULL);
INSERT INTO purge_rank_batches
SELECT t.id, (SELECT json_group_array(value) FROM (
    SELECT e.value FROM json_each(t.params, '$.job_ids') e
    WHERE NOT EXISTS (SELECT 1 FROM purge_summary_jobs p WHERE p.id = e.value)
    ORDER BY e.key
))
FROM purge_rank_inputs t
WHERE EXISTS (SELECT 1 FROM json_each(t.params, '$.job_ids') e JOIN purge_summary_jobs p ON p.id = e.value);
DROP VIEW purge_rank_inputs;

UPDATE tasks SET params = json_set(params, '$.job_ids', json((SELECT remaining FROM purge_rank_batches WHERE task_id = tasks.id))),
    state = CASE WHEN state IN ('queued','waiting_user') AND id IN (SELECT task_id FROM purge_rank_batches WHERE remaining = '[]')
                 THEN 'canceled' ELSE state END,
    updated_at = max(updated_at + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER))
WHERE id IN (SELECT task_id FROM purge_rank_batches);
DROP TABLE purge_rank_batches;

DELETE FROM job_scores WHERE job_id IN (SELECT id FROM purge_summary_jobs);

-- 只在本次事务内暂停普通删除的去重标记；jobs_fts_ad 仍会同步清理全文索引。
DROP TRIGGER jobs_mark_delete;
DELETE FROM jobs WHERE id IN (SELECT id FROM purge_summary_jobs);
-- +goose StatementBegin
CREATE TRIGGER jobs_mark_delete AFTER DELETE ON jobs BEGIN
    INSERT OR REPLACE INTO job_marks VALUES (old.platform, old.external_id, 'deleted', '已删除', CAST(unixepoch('subsec')*1000 AS INTEGER));
END;
-- +goose StatementEnd
DROP TABLE purge_summary_jobs;
