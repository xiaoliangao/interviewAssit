-- +goose Up
UPDATE proposals
SET status='expired', decided_at=CAST(unixepoch('subsec')*1000 AS INTEGER),
    updated_at=max(updated_at+1, CAST(unixepoch('subsec')*1000 AS INTEGER))
WHERE kind='feeds.campus' AND status='pending' AND EXISTS (
    SELECT 1 FROM json_each(coalesce(json_extract(proposals.items,'$.items'), proposals.items)) item
    WHERE json_extract(item.value,'$.target') IN (
        SELECT 'feed_posts/' || p.id FROM feed_posts p JOIN feed_sources s ON s.id=p.source_id
        WHERE s.kind='chickener'
    )
);
DELETE FROM feed_sources WHERE kind='chickener';
DROP INDEX IF EXISTS feed_builtin;

-- NULL 表示普通订阅条目；空字符串表示有校招字段但未提供上游来源编号。
ALTER TABLE feed_posts ADD COLUMN campus_source TEXT;
-- 旧解析器未读取扩展字段，升级后的第一次请求需要完整正文。
UPDATE feed_sources SET etag='', last_modified='' WHERE kind='rss';
