-- 这次转写是在哪做的：whisper-cpp | faster-whisper | cloud:<接入点 id>。
-- 云端转写是用户逐次选的，选了就要看得见 —— 复盘时「这段文字经过谁的手」是事实的一部分。
-- 老记录留 NULL：那时候只有本机这一条路，但不回填一个猜出来的引擎名。
ALTER TABLE interview_recordings ADD COLUMN transcribed_via TEXT;
