-- 面试内容有自己的敏感级（code-review R11）。
--
-- 之前：一轮问答的敏感级**借用它挂的那条主张**，没挂主张就判 public。
-- 后果有两条，都不是理论风险：
--   1. 不挂主张的自由回答（八股题、随口讲的项目细节）默认 public，
--      于是 `analyzeTurn` 会把它路由到云端模型；
--   2. 「可公开版」面经导出会把它整段带出去。
-- 而一场真实面试里最容易脱口而出公司内部信息的，恰恰是这类没挂主张的回答。
--
-- 现在：session 和 turn 各自有 visibility，**新自由文本默认 private**。
-- 组合载荷取所有来源的最高级（VIS_RANK: public < private < nda），
-- 所以「public 主张 + 私密回答」的结果是 private，不是 public。
--
-- 存量数据一律迁成 private：旧记录没有任何「人工审阅过可以公开」的证据，
-- 而把没有证据的东西当成可公开，正是这个缺陷本身。
ALTER TABLE interview_sessions ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private'
  CHECK (visibility IN ('public','private','nda'));

ALTER TABLE interview_turns ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private'
  CHECK (visibility IN ('public','private','nda'));

-- 公开导出是**单独审阅过的派生副本**，不是原件降级。
-- 这一列记的是「这一轮被人看过、并且同意它可以出现在公开面经里」。
-- 没有这个时间戳的轮次，任何 publicOnly 导出都不带它。
ALTER TABLE interview_turns ADD COLUMN public_reviewed_at TEXT;

CREATE INDEX idx_turns_visibility ON interview_turns(visibility);
