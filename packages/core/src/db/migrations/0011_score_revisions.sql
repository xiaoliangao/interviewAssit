-- 评分是不可变的业务记录（code-review R02 / R03）。
--
-- R02：缓存键只有 `job_id + profile_version + rubric_version`，不含 JD、
-- 解析器和实际属性。于是同一个挂牌把「熟悉 Go」改成「熟悉 Java」、
-- 重新解析之后，普通 `score` 仍然返回旧分 —— 界面上那个 100 分
-- 是对着一份已经不存在的 JD 算出来的，而且看不出来。
--
-- R03：`ON CONFLICT ... DO UPDATE` 覆盖同一行，而 `applications.score_id`
-- 还指着它。于是「改了 JD 之后强制重算」会把**三个月前那次投递**
-- 当时的分数一起改掉 —— 历史记录被现在的规则改写了。
--
-- 改法：
--   1. 指纹进表：参与评分的全部输入（选定 posting 的 JD hash、解析器版本、
--      有效属性、公司信号、rubric 内容、profile 版本、算法版本）算一个 hash。
--      输入变了就是另一次评分，不是同一次评分的新值。
--   2. 只追加不覆盖：同一 (job_id, input_sha256) 复用，不同则新增一行。
--      被投递引用的那一行永远不动。
--   3. 当前分数 = 该 job 在当前 profile/rubric 下**最新**的那一行。

-- 旧的三元组唯一索引正是「覆盖」的成因，去掉它
DROP INDEX IF EXISTS idx_scores_triple;

-- 参与评分的输入指纹。旧行没有，按 NULL 处理：它们会被视作
-- 「来源不完整的历史值」，下次评分照常新增一行，但不假装它们能对上。
ALTER TABLE job_scores ADD COLUMN input_sha256 TEXT;

-- 同一份输入只算一次
CREATE UNIQUE INDEX idx_scores_input ON job_scores(job_id, input_sha256)
  WHERE input_sha256 IS NOT NULL;

-- 取「当前分数」用：同一 job + 版本三元组里最新的一行
CREATE INDEX idx_scores_current ON job_scores(job_id, profile_version, rubric_version, created_at DESC);
