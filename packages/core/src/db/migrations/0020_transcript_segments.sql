-- 转写的分段那一份，之前存了但读不回来。
--
-- transcribeRecording 把带时间戳的 segments.json 也 putArtifact 了一份，
-- 可它的 hash 是「分段内容」的 hash，和 transcript_sha256（正文的 hash）
-- 不是同一个 —— 于是那份文件落在另一个目录里，没有任何地方记得它在哪。
-- 写进去却取不出来的数据，比不存更糟：它看着像是有备份。
ALTER TABLE interview_recordings ADD COLUMN transcript_segments_sha256 TEXT;
