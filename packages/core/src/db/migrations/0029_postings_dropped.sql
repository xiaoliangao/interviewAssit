-- 你删掉、并说了「以后别再收」的挂牌（2026-10-04，用户要求岗位池能删）。
--
-- 只删不记的话，下一轮自动采集会把它原样收回来 —— 今天删了二十个不想看的，明天又全回来了。
-- 「不投这个」（jobs_ignored）是另一件事：它带原因、进口径复盘，岗位本身留着；这里是岗位已经删了，
-- 只记一个「这个站上的这一条别再收」。
--
-- 按挂牌记（站 + 站内 id），不按岗位记：岗位身份键里有城市、职位名，同一个站改一个字就对不上了，
-- 而站内 id 不变。不连 jobs / postings 的外键 —— 它们已经删掉了。
CREATE TABLE postings_dropped (
  platform        TEXT NOT NULL,
  platform_job_id TEXT NOT NULL,
  -- 给人看的：哪天删的、删的是什么。将来做「删过的」列表要用
  title           TEXT,
  company         TEXT,
  dropped_at      TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (platform, platform_job_id)
);
