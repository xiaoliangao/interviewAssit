-- 准备度（readiness）：「被追问时你现在讲不讲得清」。另起一张表，不进 claim_events。
--
-- claim_events 是**事实变更**账本，三处派生逻辑读它：简历版本过没过时（resume/versions.ts）、
-- 生成时的事件水位（resume/generate.ts）、文件落后判定（facts/claims-write.ts）。
-- 自评事件混进去，一次模拟面试就会让所有引用这条主张的简历版本显示「已过时」——
-- 而事实一个字都没变。DESIGN 原话：claim 事实变更与 readiness 变更分别留事件。
--
-- 没有「当前值」这一列：当前准备度是这张表的投影（最近一条事件的值）。
-- 存一份当前值就有两份真相，迟早对不上。
CREATE TABLE claim_readiness_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id    TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  readiness   TEXT NOT NULL CHECK (readiness IN ('solid','shaky','failed')),
  -- real_interview / mock_interview 来自自评；manual 是人的补偿事件（复核、撤销、「我复习过了」）
  source      TEXT NOT NULL CHECK (source IN ('real_interview','mock_interview','manual')),
  turn_id     TEXT REFERENCES interview_turns(id) ON DELETE SET NULL,
  note        TEXT,
  occurred_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_readiness_claim ON claim_readiness_events(claim_id, id);

-- 训练曾经自动改过账本（2026-09-30 之前的 recordAnswer）。那些 claim_events 留着不动；
-- 人看过之后的处置记在这里，「看过并维持」和「没看过」要分得开。
-- 一条事件只复核一次：主键就是事件 id
CREATE TABLE claim_event_reviews (
  event_id    INTEGER PRIMARY KEY REFERENCES claim_events(id) ON DELETE CASCADE,
  decision    TEXT NOT NULL CHECK (decision IN ('kept','reverted')),
  note        TEXT,
  reviewed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
