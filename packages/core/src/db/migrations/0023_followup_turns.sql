-- 追问串（DESIGN §8.2 / plan S3.1）。
--
-- 在这之前，一场模拟里的题全是**并列**的：计划出几道就几道，答完一道跳下一道。
-- 而真实面试不长这样 —— 面试官听完你的回答，接着问的那一句才是真正要命的，
-- 「这个数怎么测的」后面还跟着「那基线是怎么定的」。
--
-- 所以追问是 turn，不是把对话塞进上一条 turn 的 answer 里：
-- 复盘、逐答分析、错题回流读的单位都是 turn，塞进文本里等于这三条路都看不见它。
ALTER TABLE interview_turns ADD COLUMN parent_turn_id TEXT REFERENCES interview_turns(id) ON DELETE CASCADE;

-- 按根问题取整串。复盘要把「原题 → 你的回答 → 追问 → 你的回答」连着看，
-- 拆开看的话每一句都像答得挺好
CREATE INDEX idx_turns_parent ON interview_turns(parent_turn_id);
