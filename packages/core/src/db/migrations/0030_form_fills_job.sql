-- 网申填表（S4.5，2026-10-05）：表单快照挂到岗位上。
--
-- 填写那一下就已经把字交给了网站 —— 网申页会自动保存，所以「我在那家表里写了什么」
-- 在点「记录投递」之前就是一个事实，快照当场存（application_id 先空着）。
-- 记录投递时按岗位把还没归属的那几张表并进去。
--
-- 按岗位不按挂牌：同一个岗位挂在官网和 BOSS 两处，填表时认出的是官网那条，
-- 记录投递时用的可能是另一条 —— 按挂牌对，就永远并不上。
ALTER TABLE form_fills ADD COLUMN job_id TEXT REFERENCES jobs(id) ON DELETE SET NULL;
-- 填写的时间。原来那列 submitted_at 记的是投递时间（并进投递时写），不是填表的时间
ALTER TABLE form_fills ADD COLUMN filled_at TEXT;
CREATE INDEX idx_form_fills_job ON form_fills(job_id, application_id);
