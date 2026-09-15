-- 题目按招聘类型分档。
--
-- 实习面两轮问八股、社招面四轮问架构，但在这之前它们共用同一个题库和
-- 同一个难度画像。后果是两头都不对：找实习的人被「设计一个分布式事务方案」
-- 挡在第一道题，社招的人翻到「介绍一下你的课程设计」。
--
-- NULL = 三档都适用，这是默认。绝大多数八股题确实三档都问，
-- 所以默认值必须是「都适用」而不是「都不适用」——
-- 后者会让已有的题在切换招聘类型之后集体消失。
ALTER TABLE questions ADD COLUMN applies_to TEXT;

-- 按档查是复习队列每次都要做的事
CREATE INDEX idx_questions_applies ON questions(applies_to);

-- 这道题是从哪道题扩展来的（模型扩展，见 drill/expand.ts）。
-- 三个月后翻到一道题时，「它是怎么来的」要还在。
ALTER TABLE questions ADD COLUMN derived_from TEXT REFERENCES questions(id) ON DELETE SET NULL;
