-- +goose Up
-- 这次批量检查把技术故障误记为页面不可用，只复位该窗口内的开放岗位。
UPDATE jobs
SET check_state = NULL, checked_at = NULL
WHERE status = 'open' AND check_state = 'unreachable'
  AND checked_at >= unixepoch('2026-12-02T14:00:00Z') * 1000
  AND checked_at <  unixepoch('2026-12-02T17:00:00Z') * 1000;
