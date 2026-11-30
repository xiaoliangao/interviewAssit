# mem0 的提示词（参考）

`prompts.py` 取自 [mem0ai/mem0](https://github.com/mem0ai/mem0) 的 `mem0/configs/prompts.py`（main 分支，2026-11-30 下载），Apache-2.0。

第 5 步的后台抽取照它的两次调用写（设计「记忆和能力 · 写入」）：

- 抽事实：`USER_MEMORY_EXTRACTION_PROMPT`（只看用户说的话）。
- 比对更新：`DEFAULT_UPDATE_MEMORY_PROMPT` 和 `get_update_memory_messages`（新增 / 更新 / 删除 / 不变）。

我们的版本改成中文、按固定属性列表、带准入三关和证据编号，删除不由抽取做（只有你说「忘掉」才删）。改写后的提示词文件头注明出处和许可证。
