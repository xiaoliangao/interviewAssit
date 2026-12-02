-- +goose Up
-- 旧版把单个岗位的内容错误挂起为整批失败。只恢复这些已知诊断，保留任务参数和尝试次数。
UPDATE tasks
SET state = 'queued', last_error = NULL, lease_until = NULL,
    next_run_at = CAST(unixepoch('subsec') * 1000 AS INTEGER),
    updated_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE kind = 'rank.score' AND state = 'waiting_user' AND last_error IN (
    '解析岗位描述失败：模型回答未通过结构校验',
    '解析岗位描述失败：模型回答不完整',
    '岗位打分失败：模型回答未通过结构校验',
    '岗位打分失败：模型回答不完整',
    'JD 解析结果格式无效',
    '岗位的结构化 JD 格式无效',
    '岗位评分模型输出格式无效'
);
