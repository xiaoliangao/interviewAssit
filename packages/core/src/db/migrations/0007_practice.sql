-- 专项练习：八股与算法（DESIGN §9.4）
--
-- 「复习」和「练习」是两件事，所以不是同一个入口：
--   复习 = 系统按 SM-2 告诉你今天该看哪些（到期驱动）
--   练习 = 你自己说「今天练 MySQL」或「今天练 DP」（大纲驱动，不管到不到期）
-- 但它们共用同一张 reviews 表 —— 练习的结果必须回流到复习计划里，
-- 否则你会有两套互不知情的记录，而「我到底会不会这道题」有两个答案。

-- 八股和算法在界面、计时、评分口径上都不一样，但都是「一道题 + 一次自评」，
-- 拆成两张表只会让 reviews / practice_attempts 全部要分叉。
ALTER TABLE questions ADD COLUMN kind TEXT NOT NULL DEFAULT 'concept';  -- concept | algorithm
ALTER TABLE questions ADD COLUMN difficulty TEXT;                        -- easy | medium | hard
ALTER TABLE questions ADD COLUMN url TEXT;                               -- 原题链接（算法题常有）

CREATE INDEX idx_questions_kind ON questions(kind);

-- 每次练习留一条痕。
--
-- 和 reviews 分开：reviews 每题只有一行，回答「下次什么时候再来」；
-- attempts 是**历史**，回答「这题我是不是每次都栽在同一个地方」——
-- 算法题尤其需要，因为「上次想到了但写挂了」和「这次根本没思路」
-- 是完全不同的处境，只看最后一次自评分辨不出来。
CREATE TABLE practice_attempts (
  id          TEXT PRIMARY KEY,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  grade       INTEGER NOT NULL,          -- 与 SM-2 同一口径 0..5
  seconds     INTEGER,                   -- 算法题才有意义；八股题留空
  note        TEXT,                      -- 这次卡在哪 / 当时的思路
  -- 提前练（没到期就练）不延长间隔，只记一笔。见 drill/practice.ts 的说明。
  counted     INTEGER NOT NULL DEFAULT 1 CHECK (counted IN (0,1)),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_attempts_question ON practice_attempts(question_id, created_at DESC);
