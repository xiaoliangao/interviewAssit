-- 岗位池的生命周期（2026-10-04）。
--
-- 在这之前池子只进不出：下架的岗位永远挂着、每改一次 rubric 就多一整套评分、
-- 访问记账和采集日志按天累加、被替换掉的 JD 文件没人回收。单看哪一条都不大，
-- 合起来就是「越用越慢、越用越乱」—— 一个用了三个月的池子里，一半是早就没了的岗位。
--
-- 规则在 jobs/maintain.ts，这里只放它需要的两样东西。

-- 这一轮是你点的，还是到点自己跑的。自动采集的「上次什么时候跑的」靠它；
-- 而且一条三个月后翻出来的采集记录，应该说得清它是谁发起的
ALTER TABLE collector_runs ADD COLUMN trigger TEXT NOT NULL DEFAULT 'manual'
  CHECK (trigger IN ('manual', 'auto'));

-- 维护记录。只留最近几十条 —— 它自己也不该变成一张越长越大的表
CREATE TABLE maintenance_runs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ran_at     TEXT NOT NULL DEFAULT (datetime('now')),
  report     TEXT NOT NULL
);

-- 「这个站上次见到它是什么时候」按站取最大值，下架判定每次都要扫
CREATE INDEX idx_postings_seen ON postings(platform, collected_at);
