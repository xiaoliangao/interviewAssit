-- 投递状态由已确认事件按发生时间归约（code-review R04 / R05）。
--
-- R04：确认和手动写入都直接 `UPDATE applications SET status = <这次的类型>`，
-- 没有按发生时间重放。于是「9-10 已确认 offer，再去确认一封 9-5 的约面邮件」
-- 会把当前状态倒退回 interview。补确认一封旧邮件是很正常的动作，
-- 而它不该改变「我现在走到哪了」。
--
-- R05：驳回一条邮件提议是**物理删除**那一行，而去重证据（message-id）
-- 恰好也只存在这一行里。于是同一封信再扫一次又会写回来 —— 你驳回的东西
-- 会自己长回来，而且看不出为什么。

-- 记录时间和发生时间分开：前者是审计（这条什么时候进的库），
-- 后者是事实（这件事什么时候发生的）。归约只看后者。
ALTER TABLE application_events ADD COLUMN recorded_at TEXT NOT NULL DEFAULT (datetime('now'));

-- 驳回改成软删除：行留着，决策也留着。
-- 保留这一行同时解决两件事：message-id 去重仍然成立，
-- 而且「我为什么没有这条事件」将来还查得到。
ALTER TABLE application_events ADD COLUMN rejected_at TEXT;

CREATE INDEX idx_app_events_projection
  ON application_events(application_id, confirmed_by_user, occurred_at);
