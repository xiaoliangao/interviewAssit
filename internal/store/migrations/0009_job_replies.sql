-- +goose Up
UPDATE schedules SET enabled = 0 WHERE task_kind = 'jobs.collect';
UPDATE tasks SET state = 'canceled' WHERE kind = 'jobs.collect' AND state = 'queued' AND schedule_id IS NOT NULL;

ALTER TABLE jobs ADD COLUMN reply_state TEXT CHECK (reply_state IN ('waiting','replied','no_reply'));
ALTER TABLE jobs ADD COLUMN greeted_at INTEGER;
ALTER TABLE jobs ADD COLUMN replied_at INTEGER;
ALTER TABLE jobs ADD COLUMN reply_checked_at INTEGER;
ALTER TABLE jobs ADD COLUMN archive_reason TEXT NOT NULL DEFAULT '';
CREATE INDEX jobs_pending_reply ON jobs(reply_state) WHERE reply_state IN ('waiting','no_reply');

-- 保留平台编号，即使原岗位物理删除，也能在打开详情前去重。
CREATE TABLE job_marks (
    platform TEXT NOT NULL, external_id TEXT NOT NULL,
    mark TEXT NOT NULL CHECK (mark IN ('archived','deleted','greeted','no_reply')),
    reason TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY (platform, external_id, mark)
) STRICT;

UPDATE jobs SET greeted_at = (
    SELECT min(coalesce(e.confirmed_at, a.updated_at))
    FROM applications a LEFT JOIN app_events e ON e.application_id = a.id AND e.to_status = 'greeted'
    WHERE a.job_id = jobs.id AND a.channel = 'boss' AND (e.id IS NOT NULL OR a.status = 'greeted')
) WHERE platform = 'boss';
-- 已确认的对外动作可能先于本地投递事件入库。
UPDATE jobs SET greeted_at = coalesce((
    SELECT min(coalesce(json_extract(receipt, '$.confirmed_at'), updated_at)) FROM outward_actions
    WHERE target_ref = 'jobs/' || jobs.id AND kind = 'greet' AND state = 'confirmed'
), greeted_at) WHERE platform = 'boss';
UPDATE jobs SET reply_state = 'waiting' WHERE greeted_at IS NOT NULL;
INSERT INTO job_marks SELECT platform, external_id, 'greeted', '已打招呼', greeted_at FROM jobs WHERE greeted_at IS NOT NULL;
INSERT INTO job_marks SELECT platform, external_id, 'archived', '已归档', updated_at FROM jobs WHERE status = 'archived';

-- 手动核实和自动回执都经过同一条投递事件。
-- +goose StatementBegin
CREATE TRIGGER jobs_track_greeting AFTER INSERT ON app_events WHEN new.to_status = 'greeted' BEGIN
    UPDATE jobs SET reply_state = 'waiting', greeted_at = new.confirmed_at
    WHERE id = (SELECT job_id FROM applications WHERE id = new.application_id AND channel = 'boss')
      AND platform = 'boss' AND greeted_at IS NULL;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER jobs_confirm_greeting AFTER UPDATE OF state ON outward_actions
WHEN new.kind = 'greet' AND new.state = 'confirmed' AND old.state <> 'confirmed' BEGIN
    UPDATE jobs SET reply_state = 'waiting', greeted_at = coalesce(json_extract(new.receipt, '$.confirmed_at'), new.updated_at)
    WHERE id = CAST(substr(new.target_ref,6) AS INTEGER) AND new.target_ref = 'jobs/' || id
      AND platform = 'boss' AND greeted_at IS NULL;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER jobs_mark_greeting AFTER UPDATE OF greeted_at ON jobs WHEN new.greeted_at IS NOT NULL BEGIN
    INSERT OR IGNORE INTO job_marks VALUES(new.platform, new.external_id, 'greeted', '已打招呼', new.greeted_at);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER jobs_mark_archive AFTER UPDATE OF status, archive_reason ON jobs WHEN new.status = 'archived' BEGIN
    INSERT OR REPLACE INTO job_marks VALUES (new.platform, new.external_id, 'archived', new.archive_reason, new.updated_at);
    DELETE FROM job_marks WHERE platform = new.platform AND external_id = new.external_id AND mark = 'no_reply';
    INSERT INTO job_marks SELECT new.platform, new.external_id, 'no_reply', new.archive_reason, new.updated_at
    WHERE new.archive_reason = '3 天未回复';
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER jobs_unmark_archive AFTER UPDATE OF status ON jobs WHEN old.status = 'archived' AND new.status <> 'archived' BEGIN
    DELETE FROM job_marks WHERE platform = new.platform AND external_id = new.external_id AND mark IN ('archived','no_reply');
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER jobs_mark_delete AFTER DELETE ON jobs BEGIN
    INSERT OR REPLACE INTO job_marks VALUES (old.platform, old.external_id, 'deleted', '已删除', CAST(unixepoch('subsec')*1000 AS INTEGER));
END;
-- +goose StatementEnd
