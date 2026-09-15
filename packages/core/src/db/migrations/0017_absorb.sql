-- 面经 → 练习：这道题是从哪一场面试的哪一轮吸收来的。
--
-- 在这之前这条路根本不存在：`interview/` 里一次 addQuestion 都没有。
-- 你面完一场、逐题记下来、自评过一遍，然后那些题就停在那场面试里 ——
-- 进不了复习队列，下次还是忘。而那恰恰是最该复习的一批题：
-- 有人真的拿它筛过你。
--
-- 记下来处有两个用途：面经那边能显示「这一轮已经吸收过了」（免得重复点），
-- 练习这边能从一道题走回它出自哪一场面试。
ALTER TABLE questions ADD COLUMN from_turn_id TEXT REFERENCES interview_turns(id) ON DELETE SET NULL;

-- 一轮问答最多吸收成一道题。重复点「吸收」不该在库里长出两道一样的题 ——
-- 内容去重能挡住大部分，但你要是改过措辞它就挡不住了。
CREATE UNIQUE INDEX idx_questions_from_turn ON questions(from_turn_id)
  WHERE from_turn_id IS NOT NULL;
