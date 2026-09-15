-- 面试排期（DESIGN §7.4 / plan S2.2）。
--
-- 在这之前，「什么时候面」这件事在库里根本没有位置：CLI 的 assit calendar
-- 要你手输 --at，当场生成一份 .ics 就完事，没有任何东西被记下来。
-- 于是今日页的日程条出不来、备战包不知道该为哪一场准备、改期也无从谈起。
--
-- 本地排期是业务真源，.ics 只是导出物。系统日历不回读 ——
-- 那需要自动化权限，而且一个悄悄往你工作日历里塞条目的工具，
-- 第一次塞错地方你就再也不会信它。
CREATE TABLE interview_schedules (
  id              TEXT PRIMARY KEY,
  application_id  TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  round           TEXT NOT NULL,           -- 笔试 / 一面 / 二面 / HR 面 …
  -- 绝对时刻，带偏移。含糊的时间不入库，在写之前就被拦掉：
  -- 一场记成明天上午的面试，比没记更糟
  start_at        TEXT NOT NULL,
  -- IANA 时区名，给人看的那一半。start_at 已经是绝对时刻，
  -- 但「这是几点」在跨城市面试时要能还原出来
  tz              TEXT NOT NULL,
  duration_min    INTEGER NOT NULL DEFAULT 60,
  location        TEXT,                    -- 地点，或会议链接
  status          TEXT NOT NULL DEFAULT 'confirmed'
                    CHECK (status IN ('confirmed','cancelled')),

  -- ICS：UID 一生不变，改期和取消递增 SEQUENCE。
  -- 换一个 UID 的后果是日历里多出一条，旧的那条还在原地 ——
  -- 而你不会想在面试当天看到两个时间。
  ics_uid         TEXT NOT NULL UNIQUE,
  ics_sequence    INTEGER NOT NULL DEFAULT 0,

  -- 从哪条已确认事件排出来的
  source_event_id INTEGER REFERENCES application_events(id) ON DELETE SET NULL,
  note            TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_schedules_app ON interview_schedules(application_id, start_at);
CREATE INDEX idx_schedules_start ON interview_schedules(start_at);

-- 一条事件最多排出一场。同一封约面邮件被重新扫到、或者你重复点了
-- 一次「确认」，都不该在日历里长出第二场 —— 这条由数据库拦着，
-- 不靠调用方自觉。
CREATE UNIQUE INDEX idx_schedules_source ON interview_schedules(source_event_id)
  WHERE source_event_id IS NOT NULL;

-- 改期留痕。「原定周三下午，后来改到周五上午」这件事，
-- 在复盘「这家公司流程怎么走的」时是有信息量的；
-- 直接改 start_at 会把它抹掉。
CREATE TABLE schedule_revisions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  schedule_id TEXT NOT NULL REFERENCES interview_schedules(id) ON DELETE CASCADE,
  from_start  TEXT,
  to_start    TEXT,
  kind        TEXT NOT NULL CHECK (kind IN ('created','moved','cancelled')),
  reason      TEXT,
  at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_schedule_rev ON schedule_revisions(schedule_id, at);
