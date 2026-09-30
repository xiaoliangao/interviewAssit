# 工单：BOSS 在线文案 · 网申字段 · 录音（本机 + 云端 + 问答提取）

日期：2026-09-30。基线：`77894e8`（`pnpm check` 58 文件 / 1061 测试全绿，`swift build` 通过，`--ui-check` 对真实数据通过）。

**这不是第二份计划。** [plan.md](../plan.md) 仍是唯一实施计划；这份是从它派生出来的、给执行者的施工单。四个批次做完后，把每项的「执行记录」按 plan.md 里 S1 盘点那种格式追加回 §S1.5 / §S3.3，然后这个文件就可以删。

先读 [CLAUDE.md](../../CLAUDE.md) 全文。下面只写它没写的。

---

## 0 背景与决定（用户 2026-09-29 / 09-30 定的）

| 事项 | 决定 |
|---|---|
| 用途 | 先把 app 做好；做好后本人开始**投实习**；之后给朋友用 |
| 渠道 | BOSS + 官网 |
| 模型 | 接自己的 API key，在设置里打开「允许处理私有内容」。本机 Ollama **未安装** |
| BOSS 在线简历字数上限（用户在页面上看到的） | 个人优势 **100–200**（200 是硬上限，100 是建议下限）；项目描述 **500**。工作/实习经历描述的上限**没给** |
| 网申常见字段 | 要加 |
| 录音 | 音频转文字要一个**准确的本机方案**；**同时也要云端路径**。用途只有一个：把录音里「面试官的问题 + 我的回答」提出来，先做文本脱敏 |
| 联动投递（S4） | 用户的想法是「批量保存填好的表单快照，使用者确认之后再提交」。**本工单不做 S4**，见 §5 |

仓库现状你需要知道的（都是查过的事实，不是猜测）：

- 真实数据几乎为零：库里 30 个腾讯岗位（一次采集），claims / repos / applications / questions / sessions 全 0。所以任何「用真数据看效果」都得先造夹具，`tests/helpers.ts` 的 `seedClaimFile` / `seedProfileFile` 是标准做法。
- `packages/core/src/forms/` 已写完但按设计无调用方（等 S4 扩展）。本工单只改它的规则表，不接入口。
- `interview/session.ts:180` 的反向边在「真实面试答砸」时直接调低 `responsibility_level`，和文档相悖（S3.1 未做）。**本工单不碰它**，但你新写的任何代码都不许再走到它 —— 从录音导入的问答**不带 verdict**，就是为了不触发这条边。

---

## 1 通用规矩（每个批次都适用）

**加通道的固定四步**，少一步 `tests/protocol.test.ts` 会红：

1. `packages/core/src/protocol/index.ts` 的 `IpcProtocol` 加一行；DTO 放领域模块（能被 `@assit/core` 根导出）或 `protocol/types.ts`
2. `apps/sidecar/src/handlers.ts` 加 `on('xxx:yyy', …)`
3. `package.json` 的 `gen:swift` 脚本参数列表**末尾**追加通道名（Swift 生成器的通道清单就在那串参数里，`tests/protocol.test.ts` 也从那里读）
4. `pnpm gen:swift`，提交 `apps/macos/Sources/ChapterVerse/Generated/Protocol.swift`

生成器对类型的支持：interface / 嵌套对象 / 数组 / `string | null` / 字面量 union（生成 Swift 枚举，带 `CaseIterable`）/ optional。**不要把 Zod 的六选一 union 直接放进参数**，收窄在 core 里做（见 CLAUDE.md 采集源那段）。生成的客户端方法名是通道名驼峰化：`rec:transcribe` → `client.recTranscribe(_:)`；对象参数会生成 `XxxArg0` 结构；字符串枚举生成 `XxxArg0_field` / `ViewName_field`。

**加迁移**：下一个编号是 `0024`。写完 `pnpm gen:migrations`，否则 `tests/migrations.test.ts` 红。

**每个批次结束前**：

```bash
pnpm check                                   # 全部闸门
cd apps/macos && swift build && cd ../..
./apps/macos/.build/debug/ChapterVerse --ui-check     # 真数据只读；看「路径泄漏 无」
CV_APPEARANCE=light ./apps/macos/.build/debug/ChapterVerse --shot /tmp/x.png <面板>   # 用 Read 看图
```

然后提交。提交信息照仓库风格：中文、第一行说做了什么、正文只写「为什么」和踩过的坑，末尾 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。**用 `git add -A`**，这个仓库吃过 `git add -u` 把新文件漏掉一周的亏。

**闸门要用变异验**：每写一条守门测试，把被守的那行改坏一次，确认它红，再改回来。工单里标了 ⚡ 的测试必须这么验。

**不许做的**（CLAUDE.md 都有，这里只列本工单容易碰到的）：

- sidecar 里 `console.log` 到 stdout（帧流会错位），日志走 `log()` 或 stderr
- 界面文案出现路径、命令、`assit `、`.yaml`、`sqlite`（`--ui-check` 会拦）
- 日期用 `todayLocal()`
- 改 `responsibility_level` 的任何新路径（`tests/protocol.test.ts` 有一条「调用契约里没有改责任等级的路径」）
- 云端**自动**兜底。本工单确实要加云端转写，但它是「用户逐接入点声明 + 逐次确认」，永远不是失败后的 fallback
- 任何形式的自动提交

---

## 2 批次 A：网申常见字段（最小，先做）

### 2.1 现状

- `packages/contract/src/profile.ts`：`Profile.fields` 是自由 `record<string,string>`，**标量字段不需要改 contract**；`preferences` 是有 schema 的
- 事实库面板 `apps/macos/Sources/ChapterVerse/FactsPanel.swift` 的 `basic: [Field]` 是字段清单（12 列网格，`span` 取 3 的倍数）；`FactsEditing.swift` 的 `saveFacts()` 把 `certificate / language / award / preferences` **原样透传**，界面上没有编辑器
- `packages/core/src/forms/classify.ts` 的 `RULES` 是表单字段分类规则。现在**认不出**性别、出生年月、政治面貌、籍贯 —— 而事实库面板已经有这四个键（`gender` / `birth` / `political` / `hometown`）

### 2.2 要做的

**a. 标量字段**（登记字段，照抄不过模型）。在 `FactsPanel.basic` 追加：

| key | label | 控件 | span |
|---|---|---|---|
| `ethnicity` | 民族 | 文本，placeholder「汉族」 | 3 |
| `marital` | 婚姻状况 | 选择：`""` / 未婚 / 已婚 / 保密 | 3 |
| `hukou` | 户口所在地 | 文本，placeholder「浙江 杭州」 | 6 |
| `wechat` | 微信号 | 文本 | 6 |

籍贯和户口是两个字段，国企表单分开问；别合并。

**b. 实习意向**（决策字段：存默认值，**填表时只提示不自动填**）。改 contract `PreferenceDefaults`：

```ts
intern_days_per_week: z.number().int().min(1).max(7).optional(),
intern_months: z.number().positive().optional(),
accept_adjustment: z.boolean().optional(),   // 接受岗位 / 城市调剂
```

面板新加一段「实习意向」，放在「求职口径」之后：每周可实习天数、可实习月数、最早到岗（复用已有的 `available_from`）、接受调剂。段落说明写：「这几项是决策字段：填表时只会提示你，不会替你填。」`FactsDraft` 加对应字段，`adoptFacts` 读入、`saveFacts` 合并进 `preferences`（现在是整份透传，要改成「原值 + 界面改过的键」，照 `RecordDraft.merged()` 的思路）。

**c. 证书 / 语言 / 获奖三段记录编辑器。** 实习生网申最常问的就是 CET、奖学金、竞赛，而现在只能手编 YAML。把 `RecordKind` 从两个扩到五个，`FactsDraft` 加三个数组，`addRecord / removeRecord / recordBinding` 改成按 kind 分派（现在是 if/else 二选一）。卡片字段：

| kind | 字段（key · 标签 · span） |
|---|---|
| certificate | name 名称 6 · issuer 颁发方 3 · issued_at 取得 3 · expires_at 有效期至 3 · credential_id 证书编号 3 |
| language | language 语言 3 · exam 考试 3 · score 分数 3 · issued_at 时间 3 |
| award | name 名称 6 · level 级别 3 · issuer 颁发方 3 · issued_at 时间 3 |

注意 contract 里 certificate / award 的 `issued_at` 是必填 `IsoDate`，language 的可选；空字符串要写成缺省而不是 `""`（`merged()` 已经这么做）。

**d. 分类规则** `forms/classify.ts` 的 `RULES`：

登记：
- `gender`：`/^性别$|gender|sex$/i`
- `birth`：`/出生(年月|日期)|生日|date\s*of\s*birth|birthday/i`
- `political`：`/政治面貌|political/i`
- `hometown`：`/籍贯|native\s*place/i`
- `ethnicity`：`/民族|ethnic/i`
- `marital`：`/婚姻|婚否|marital/i`
- `hukou`：`/户口|户籍|hukou/i`
- `wechat`：`/微信/`

决策（排在 decision 那一组里，位置在 `expected_city` 之后）：
- `intern_days`：`/每周.*(天|日)|到岗天数|实习天数|days?\s*per\s*week/i`
- `intern_months`：`/实习(时长|周期|期限)|可实习.*月|实习.*多久/`
- `adjustment`：`/调剂|服从分配|接受.*调岗/`

`forms/plan.ts` 已经把 decision 一律 `ask_user`，不用改。

**e. 模板** `packages/core/src/facts/templates.ts` 的 `PROFILE`：`fields` 里加注释掉的四个新键示例；`preferences` 里加三个实习键的注释示例。

### 2.3 测试

- `tests/forms.test.ts` 新增：民族 / 户口 / 微信是 registry 并给出正确 `profileKey`；「每周可实习几天」「是否服从调剂」是 decision；⚡「户口所在地」不能被 `city` 规则抢走（现在 `city` 的 pattern 是 `/现居|所在城市|…/`，「户口所在地」含「所在地」但不含「所在城市」，确认不会误命中；如果命中了就给 `city` 加 veto `/户口|户籍/`）
- `tests/facts-edit.test.ts` 新增：保存带三个实习键的 preferences 能读回；`intern_days_per_week: 9` 被 contract 拒绝
- 面板：`CV_SHOT_SIZE=1180x2400 … --shot facts`，看三段记录编辑器和实习意向都拍全了

### 2.4 提交

一个提交。标题参考：「网申常见字段：民族/婚姻/户口/微信，证书·语言·获奖能在界面里编，实习意向存默认值」。

---

## 3 批次 B：BOSS 在线文案（plan S1.5）

### 3.1 口径先定死

- **BOSS 在线简历不是按岗位出的**，它是所有 HR 都看到的那一份。所以默认**不带 JD**，从全部已确认主张出；可选传 `jobId` 只用来给关键词排序，不改变选哪些主张
- **不调模型。** 材料全部来自 `candidate_wording` / `source_fact` / 已确认指标 / rubric 的 `stack`。改写那条路（`resume/generate.ts` 的 `rewrite`）以后再接，先把确定性的版本做对
- 字数按 **code point** 数（`[...text].length`），一个汉字算 1，和 BOSS 页面计数一致
- **经历描述这一组不做。** 两个原因：上限没给（不编数）；claim 没有 `employer` 字段，分不出哪条经历属于哪家公司。界面上写一句「经历描述等主张能挂到具体雇主之后再出」

### 3.2 上限常量

新文件 `packages/core/src/resume/boss.ts`：

```ts
/**
 * BOSS 在线简历三个文本框的字数上限。
 * 2026-09-30 用户在 BOSS 网页版编辑页看到的计数器，不是猜的。
 * 页面改版后这里要跟着改；改了要在这条注释里记日期。
 */
export const BOSS_LIMITS = {
  advantageMax: 200,
  advantageMin: 100,   // 建议下限：太短的「个人优势」等于没写
  projectMax: 500,
  experienceMax: null as number | null,  // 未确认，见 3.1
  source: '2026-09-30 用户在 BOSS 网页版确认',
} as const;
```

允许通过参数覆盖（测试用）。

### 3.3 算法

```ts
export interface BossField {
  key: 'advantage' | 'project';
  title: string;          // 「个人优势」 / 「项目：<repo 或 项目名>」
  text: string;
  chars: number;
  max: number;
  min: number | null;
  over: boolean;          // chars > max
  short: boolean;         // min != null && chars < min
  claimIds: string[];
  dropped: string[];      // 为了塞进预算被丢掉的 claimId（从相关性最低的丢）
}
export interface BossCopy {
  jobId: string | null;
  fields: BossField[];
  keywords: { use: string[]; skip: string[] };   // skip = JD 提到但你没证据的词
  excluded: { claimId: string; reason: string }[]; // 待确认 / 越级用词 / 数字无出处
  limits: typeof BOSS_LIMITS;
}
export function bossCopy(db: Db, facts: FactBase, opts: { jobId?: string; jdText?: string; limits?: Partial<typeof BOSS_LIMITS> }): BossCopy
```

步骤：

1. 候选 = `facts.claims` 里 `verification_status === '已确认'` 的。其余「待确认 / 已过期」进 `excluded`（reason 写状态）；「不采用」不报（用户已决定）。这个口径和 `generate.ts` 的 `excludedClaims` 一致
2. 每条先算 bullet：`baselineBullet(c, { includePlaceholders: false })`（`resume/select.ts`）。再过闸门：`inspect({ mode: 'final', claims: [c], bullets: [{claimId, section, text}] })`（`resume/guard.ts`），有 `level_overreach` / `unsupported_number` / `unwritten_boundary` 的整条剔除进 `excluded`。**不要自己再写一遍词表检查**，闸门只有一处
3. 排序：有 JD 时用 `selectClaims(candidates, jdText, { max: 999 })` 的分数；没 JD 时按 责任等级（项目负责人 > 主导 > 负责模块 > 参与）再按 `id`
4. **个人优势**：开头一句「熟悉 A、B、C」，A/B/C 来自 rubric `stack`（`usecases/context.ts` 的 `rubricOrNull()` + `extraTech()`）；有 JD 时只保留 JD 提到的、并按 JD 词频排；没 JD 全列。后面按顺序追加各主张的 `candidate_wording ?? source_fact`（**不带指标括号**，这段是概述），用「；」连，逐条试塞，塞不下就停并记入 `dropped`。目标 ≤ 200；不足 100 标 `short`
5. **项目描述**：按 `code_evidence.repo` 分组（没有 repo 的归「其他项目」），每组一个 field，`title` 用 repo 名（去掉 owner/ 前缀）。组内 bullet 按 `1. …\n2. …` 排，逐条试塞 ≤ 500，塞不下的进 `dropped`
6. **关键词**：`proven` = rubric stack ∪ 所有已确认主张文本的 `extractTokens`（`resume/select.ts`）里的拉丁 token。有 JD 时：JD 的拉丁 token ∩ proven → `use`；JD 的拉丁 token − proven → `skip`。没 JD：`use` = stack，`skip` 空。**`skip` 只展示不写进任何文案** —— 这就是验收里「不为补 JD 词编经历」那一条

JD 文本的获取：`usecases/resume.ts` 里 `jdOfJob()` 目前是模块私有函数，**导出它**（不要复制一份）。

### 3.4 接口

- 通道 `'boss:copy': { params: [input: { jobId?: string }]; result: BossCopy }`（记得 package.json 那串加 `boss:copy`）
- handler 里：`bossCopy(getDb(), loadFactsOrThrow(), input)`；`loadFactsOrThrow` 在 `facts/validate.ts`
- CLI：`apps/cli/src/index.ts` 加 `assit boss [--job <id>]`，逐段打印「标题 · x/上限」和正文，`skip` 关键词单列。CLI 声明的每个 option 必须被 action 读（§12.3 纪律）
- 从 `resume/index.ts` 导出 `boss.ts`

### 3.5 界面

`ResumePanel.swift` 在「生成」段之后加一段「BOSS 在线简历」：

- 一行说明：「这份不按岗位出，是给所有 HR 看的那一版。按当前选中的岗位给关键词排序。」+ 按钮「出文案」
- 每个 field 一块：标题、右侧 `x/200`（`over` 或 `short` 时上朱，否则墨），正文用 `Text(...).textSelection(.enabled)`，按钮「复制」写 `NSPasteboard.general`（`clearContents()` 后 `setString(_:forType: .string)`）
- `dropped` 非空：一行朱字「塞不下，略过了 N 条」+ claimId
- `excluded` 非空：一块「没进文案的主张」（照 `result()` 里 `excludedClaims` 那块的样子）
- `keywords.skip` 非空：一行墨字「JD 提到但你没有证据的词，没写进去：…」
- 经历描述：一行墨字说明为什么没有（3.1）

`AppModel` 加 `@Published var bossCopy: BossCopy?` 和 `func makeBossCopy() async`，放在 `App.swift` 现有 resume 那组函数旁边。

### 3.6 测试 `tests/boss-copy.test.ts`

夹具用 `seedProfileFile` + 多次 `seedClaimFile`，然后 `loadFactsOrThrow()`。

1. ⚡ 个人优势 ≤ 200、每个项目 ≤ 500，塞不下的出现在 `dropped` 且正文里确实没有它。**变异**：把 `projectMax` 覆盖成 9999 → 第二个断言必须红
2. ⚡ 一条「参与」级主张的 `candidate_wording` 写着「主导…」→ 它进 `excluded`，任何 field 正文都不含「主导」
3. ⚡ `candidate_wording` 里有主张材料里没有的数字（如「提升 80%」而 metrics 为空）→ 进 `excluded`，正文不含 `80`
4. 「待确认」主张进 `excluded`（reason 含状态），「不采用」不出现在任何地方
5. 有 JD：`keywords.use ⊆ proven`；JD 独有的技术词进 `skip` 且不出现在任何 field 正文
6. 中文按 1 字计：一段 150 个汉字的 wording，`chars === 150`
7. 没有任何已确认主张时不抛错，返回空 fields + 全部 excluded（界面要能显示「先去核实」）

### 3.7 提交

标题参考：「BOSS 在线文案：个人优势 200、项目 500，逐段复制；上限是页面上数出来的」。正文记下：不按岗位出、不调模型、经历描述为什么缺。

---

## 4 批次 C：录音 —— 本机准确转写、云端转写、问答提取

这一批改的是设计边界，**先改文档再改代码**（4.1），否则文档和代码会像 S3.1 那样反着说。

### 4.1 边界变更（用户 2026-09-30 决定）

原规则（DESIGN §8.5、CLAUDE.md「边界」、`transcribe.ts` 头注释与 `NoLocalEngine` 文案、`ReviewPanel.swift` 的两处说明、`Dictation.swift` 第 31–33 行的注释）：「转写只在本机做，没有云端兜底」。

新规则：

> 转写**默认本机**。云端转写存在，但满足三个条件才走得到：① 用户在设置里对**某一个**接入点声明「允许把面试录音发给它」；② 每一份录音**每次**转写时显式选「云端」并再确认一次；③ 这次是走哪里转的写进记录行（`transcribed_via`），复盘时看得见。**它永远不是本机失败后的自动兜底** —— 本机引擎不在时报的仍然是安装指引，不是「要不要试试云端」。

改 DESIGN §8.5：在「留下来的三条没变」那一段前面加一条带日期的方向记录（照上面 09-13 / 09-18 那段的写法，把两边理由都留下：为什么原来不许 —— 对方的声音；为什么现在开 —— 用户接了自己的 key、用途只是提问答、且做成了逐接入点声明 + 逐次确认，不是开关），然后把第二条 bullet 和对照表里「转写」那一行改成新规则。CLAUDE.md「边界」里录音那条同步改。**模拟面试的听写不变**（`requiresOnDeviceRecognition` 仍是硬的）—— 那边的理由是「不落盘」，和这里无关；`Dictation.swift` 那句「同 transcribe.ts 那条」的引用改成引用 §8.5.1 自己的理由。

### 4.2 本机转写：准确方案

不存在「装一个包就自动最准」，准确度主要由**模型档位**和**中文相关的两个参数**决定。要做的：

**a. 模型档位。** `detectEngine()` 现在在模型目录里挑**体积最大**的 ggml 文件，这个规则保留（large-v3 3.1GB 确实最准），但界面要告诉人装哪个。推荐顺序：`ggml-large-v3.bin`（最准，Apple Silicon 上 1 小时录音约 10–15 分钟）→ `ggml-large-v3-turbo.bin`（快 5 倍左右，中文略逊，1.6GB）→ `ggml-medium.bin`。faster-whisper 那条路默认模型从 `medium` 改成 `large-v3`。

**b. 初始提示。** whisper 对中文有两个已知毛病：随机输出繁体、术语音译成汉字。给一段初始提示能压住大半：

```
以下是一场中文技术面试的录音，有面试官提问和候选人回答。技术术语保留英文原文，如 Redis、Kubernetes、gRPC。
```

whisper.cpp 加参数 `--prompt <上面这句>`（这台机器没装 whisper-cli，参数名没能现场核对；动手前 `brew install whisper-cpp` 后跑一次 `whisper-cli --help` 确认，别照抄）；faster-whisper（`whisper-ctranslate2`）加 `--initial_prompt <同上>` 和 `--vad_filter True`（跳过静音段，长录音里能少一批幻觉句）。这句提示放在 `transcribe.ts` 里当常量，注释写清为什么。

**c. 引擎状态通道。** 现在「装没装」只有点转写失败时才知道。加 `'rec:engine': { params: []; result: { engine: EngineInfo | null; hint: string } }`，`hint` 是没装时的安装指引（把 `NoLocalEngine` 那段话搬过来并按 4.1 改文案，去掉「不会有云端兜底」那两句）。`RecordingsView` 导入框下面显示一行：有引擎就写「本机转写：whisper.cpp · large-v3」，没有就上朱写 hint。

**d. 说话人分离（谁在说）不在本机做。** 本机做说话人分离要 pyannote 一类的模型和 Python 环境，对「给朋友用」不现实。问答的切分放在 4.4 的文本层做 —— 面试里「问题」本身就长得像问题，模型在文本上切比声学上切准得多，而且切完还要人过一遍。

**e. 给朋友用的零安装路线（本工单不做，记下来）：** macOS 的 `SFSpeechURLRecognitionRequest` 配 `requiresOnDeviceRecognition = true` 能在本机转文件，zh-CN 有本机模型，不用装任何东西。它要走外壳（第七项反向能力 `host:transcribe-file`），准确度低于 large-v3。等 S5.7 分发阶段再评。

### 4.3 云端转写

**配置。** `packages/core/src/models/config.ts` 的 `ProviderEntry` 加：

```ts
/**
 * 允许把**面试录音**发给这个接入点转写。默认 false。
 * 这和 accepts_private 是两个不同的决定：private 是你自己的东西；
 * 录音里有对方的声音，这是你替对方做的决定，工具证实不了对方同意过。
 * 所以单独一栏、单独勾，勾了之后每次转写还要再确认一遍。
 */
accepts_recordings: z.boolean().default(false),
/** 转写用的模型名，如 whisper-1 / gpt-4o-transcribe / whisper-large-v3。空 = 这个接入点不做转写 */
audio_model: z.string().optional(),
```

只对 `protocol === 'openai'` 有意义（Anthropic 协议没有转写接口），anthropic 的接入点界面上不显示这两栏。`ProviderView` 加 `acceptsRecordings` / `audioModel`；`SettingsEditing.swift` / `SettingsPanel.swift` 照 `acceptsPrivate` 的样子加开关和模型名输入框，开关旁边的说明文字就用上面注释那三句。

**调用。** `audio/transcribe.ts`：

- `Engine` 加 `'cloud'`；`Transcript.engine` 类型跟着变
- 新函数 `transcribeFileCloud(wavPath, entry: ProviderEntry, key: string | null, opts)`：`POST ${normalizeBaseUrl(entry.base_url)}/audio/transcriptions`，multipart：`file`、`model = entry.audio_model`、`language = zh`、`response_format = verbose_json`、`prompt = 4.2b 那句`。响应的 `segments[].{start,end,text}` 转成 `TranscriptSegment`；没有 `segments` 就只取 `text`（segments 为空，如实表达）。`fetch` 通过 `opts.fetchImpl` 可注入，测试不打网
- **大小限制**：OpenAI 协议单次 25MB。超过时用 ffmpeg 按 10 分钟切段（`-f segment -segment_time 600 -c copy`，`recording.ts` 里已经有 ffmpeg 调用的样子），逐段转、时间戳加偏移后拼回；没有 ffmpeg 就报错说明「录音超过 25MB，装 ffmpeg 或改本机转写」，不截断不静默
- `transcribeRecording(db, id, opts)` 的 `opts` 加 `via?: 'local' | { cloud: string /* provider id */ }`，默认 `'local'`。走 cloud 时：读 `readProviderConfig()` 找到 entry；`!entry.accepts_recordings || !entry.audio_model` → 抛错，文案指向设置页那两栏；key 用 `readProviderKey(entry.id)`；成功后 `UPDATE interview_recordings SET transcribed_via = 'cloud:' || ?`；本机成功写 `'whisper-cpp'` / `'faster-whisper'`
- 用量记账：`recordUsage(db, { task: 'transcribe', provider, model, redaction_level: 'secrets', visibility: 'nda', cache_hit: 0 })`。`UsageRow.task` 已经是 `string`，直接写；**不要**把 `transcribe` 加进 `Task` / `DEFAULT_ROUTES` —— 它不经 `complete()` 路由，硬塞进路由表会让 §12.3「路由表里的任务必须有调用方」那条名不副实

**迁移** `0024_transcribed_via.sql`：

```sql
-- 这次转写是在哪做的：whisper-cpp | faster-whisper | cloud:<接入点 id>。
-- 云端转写是用户逐次选的，选了就要看得见 —— 复盘时「这段文字经过谁的手」是事实的一部分。
ALTER TABLE interview_recordings ADD COLUMN transcribed_via TEXT;
```

`RecordingRow` 加 `transcribedVia: string | null`。

**协议。** `'rec:transcribe'` 的 params 改成 `[id: string, via?: { cloud: string }]`（省略 = 本机，向后兼容）；`'rec:engine'` 见 4.2c。

**界面** `RecordingsView`：

- 「本机转写」按钮不变
- 旁边加一个菜单「云端转写…」，列出 `acceptsRecordings && audioModel` 非空的接入点；一个都没有时菜单只有一项灰字「先在设置里允许某个接入点处理录音」
- 选中后弹确认（`.confirmationDialog` 或 `.alert`），正文必须写：接入点名、「这份录音里有面试官的声音，会整段发出去」、「这是你的决定，工具记下的是你的选择」。**每次都问，没有「不再提示」**
- 状态词分开：「已转写 · 本机」/「已转写 · 云端 deepseek」
- 「看文字」不变

### 4.4 从转写提取问答（plan S3.3「录音→会话」）

这是用户真正要的东西。链路：**转写文本 → 确定性脱敏 → 人看一眼并改 → 模型切成问答 → 人看一眼并改 → 存成一场真实面试的会话**。两处「人看一眼」都不能省。

**新文件** `packages/core/src/interview/from-transcript.ts`，从 `interview/index.ts` 导出：

```ts
/** 第一步：确定性脱敏。产出给人审的稿子，不是给模型的。 */
export function redactTranscript(db: Db, recordingId: string): { text: string; removed: string[] }
```
- 底层 `scrubSecrets`（`models/redact.ts`，手机号 / 邮箱 / 密钥 / 内网地址已经在里面）
- 再删自己：`profile.fields` 里的 `name.zh` / `name.en` / `phone` / `email` / `wechat` 原文替换成「我」/「«手机»」等
- 再删公司：这份录音 `job_id` 对应的 `companies.canonical_name` 和 `company_aliases` 全部替换成「某公司」；没关联岗位就跳过这一步并在 `removed` 里说明「没关联岗位，公司名没删」
- 面试官的名字工具不知道，**不假装删了**。返回值带一句提示，界面原样显示：「面试官的名字、部门、内部系统名，工具认不出来，你自己看一遍」

```ts
/** 第二步：模型切问答。输入的是人审过的脱敏稿，不是原文。 */
export async function extractTurns(
  db: Db,
  input: { recordingId: string; redactedText: string },
  opts: RouterOptions = {},
): Promise<{ turns: { question: string; answer: string; startSec: number | null }[]; provider: string; model: string }>
```
- `complete({ task: 'transcript_extract', visibility: 'private', system, prompt }, { db, ...opts })`
- **新任务** `transcript_extract`：`models/types.ts` 的 `Task` 和 `ALL_TASKS`、`registry.ts` 的 `DEFAULT_ROUTES`（`local:ollama`，不进 `LOCAL_FIRST`，这样 `routesWithConfig` 会把用户配的云端接入点排前面 —— 这正是用户要的「接 API key 就能用」）
- 敏感级为什么是 `private` 而不是 `nda`：原始转写是 nda（有对方的声音的文字），但**这一步的输入是用户亲手审过的脱敏派生稿**，plan §2.2 的原话是「公开材料是单独审阅过的派生版本，不修改原件敏感级」，这里同理往下降一档。原件 artifact 的级别不动
- system 提示的要点：只做切分不做评价；每一项 `{question, answer, startSec?}`；面试官的话归 question、候选人的话归 answer；寒暄和自我介绍之外的开场丢掉；**不要输出任何 verdict / 评分 / 建议**；输出 JSON 数组，不要别的。解析照 `followup.ts` 的 `parseFollowUp` 那样容忍 ``` 包裹，解析失败返回空数组（不是抛错，让界面说「模型没给出可用的切分，你可以手动加」）

```ts
/** 第三步：入库。一个事务，不带 verdict，所以不会触发反向边。 */
export function importTurns(
  db: Db,
  input: { recordingId: string; label: string; turns: { question: string; answer: string }[] },
): { sessionId: string; turnIds: string[] }
```
- 先查 `interview_sessions WHERE recording_id = ?`，已有就抛错「这份录音已经有一场面经（<label>），去面经里看」—— 不重复导入
- `startSession({ kind: 'real', label, jobId: <录音的 job_id>, recordingId })`，然后每条 `addTurn` + `saveAnswerText`（`followup.ts`，只写 answer 不写 verdict）
- 全部包在 `db.transaction(...)` 里

**协议**（三条，都加进 package.json 那串）：

```ts
'rec:redact':       { params: [id: string]; result: { text: string; removed: string[]; note: string } };
'rec:extract-turns':{ params: [input: { recordingId: string; redactedText: string }]; result: ExtractedTurns };
'rec:import-turns': { params: [input: { recordingId: string; label: string; turns: { question: string; answer: string }[] }]; result: { sessionId: string; count: number } };
```

**界面**：新文件 `apps/macos/Sources/ChapterVerse/TranscriptSheet.swift`，从 `RecordingsView` 每一行的「提取问答」按钮（`hasTranscript` 才显示）打开一个 sheet，两步：

1. 脱敏稿：`TextEditor` 可改，上面列 `removed`，下面一行朱字是 core 返回的 `note`（面试官名字要自己删）；再一行墨字「这份文字会按『私有』级走模型路由；没有可用接入点时会告诉你去设置里开」；按钮「切成问答」
2. 问答清单：每条 question / answer 两个可编辑框 + 删除；底部「存成一场面经」，标签默认用录音的 label；成功后关闭 sheet、刷新面经列表并选中那一场

`AppModel` 的方法放在 `ReviewEditing.swift`（录音那组函数旁边）。`PrivacyBlocked` 的报错原样显示 —— `models/types.ts:90` 的 `PrivacyBlocked` 已经按敏感级分成「私有级指向那个开关、保密级直说没有开关」两种文案，`complete()` 抛出来就自然带上，不要再包一层。

### 4.5 测试

`tests/audio.test.ts` 追加：

1. ⚡ 没有本机引擎、也没指定 `via.cloud` 时抛 `NoLocalEngine`，**不会**自己去找云端接入点。变异：在 `transcribeRecording` 里加一句「本机不在就找第一个 accepts_recordings 的接入点」→ 必须红
2. `via.cloud` 指向一个 `accepts_recordings: false` 的接入点 → 抛错，文案含「设置」
3. 注入 `fetchImpl`，断言请求打到 `/audio/transcriptions`、multipart 里 `model` / `language=zh` / `prompt` 都在，响应的 segments 落成 artifact，`transcribed_via = 'cloud:<id>'`
4. 本机成功后 `transcribed_via = 'whisper-cpp'`
5. whisper.cpp 参数里带 `--prompt`；faster-whisper 带 `--initial_prompt` 和 `--vad_filter`（用现有的 `runner` 注入抓参数）
6. `rec:engine` 在 PATH 里什么都没有时返回 `engine: null` 且 `hint` 不含「云端」二字

新文件 `tests/from-transcript.test.ts`（夹具：`seedProfileFile` 写上名字手机邮箱；插一家公司和一个岗位；`importRecording` 一份小 WAV 再用注入 runner 写入一份假转写）：

1. `redactTranscript`：自己的手机、邮箱、名字、公司全称和别名都不在输出里，`removed` 里逐项列出；没关联岗位时 `removed` 里有「公司名没删」
2. ⚡ `extractTurns` 走的任务是 `transcript_extract`、visibility 是 `private`：只有一个 `api:*` 且未开 `accepts_private` 的接入点时抛 `PrivacyBlocked`（用 `helpers.ts` 的 `fakeProvider` / `registryOf`，照 `tests/followup.test.ts` 那组「自己接 API key 也能追问」的写法）；开了之后走得通
3. 模型返回垃圾 → `turns` 为空，库里一条 turn 都没写
4. `importTurns`：建出 `kind = 'real'`、`recording_id` 正确、`job_id` 来自录音的会话；N 条 turn 的 `answer` 有值、**`verdict` 为 NULL**；对应 claim 的 `responsibility_level` 和 `verification_status` 一个字没变（这条就是「不触发反向边」的证明，⚡ 变异：在 importTurns 里改成调 `recordAnswer` → 必须红）
5. 同一份录音导两次，第二次抛错且库里 turn 数不变

`tests/providers.test.ts` 追加：`accepts_recordings` 默认 false；`audio_model` 可选；旧配置文件（没有这两个键）照样读得回。

### 4.6 提交

分两个提交：

- C1+C2：「录音转写：本机加初始提示与大模型档位，云端逐接入点声明、逐次确认；文档先改」
- C3：「录音→面经：脱敏稿人审、模型切问答、人审后入库；不带自评所以不动账本」

---

## 5 不在本工单里的（别顺手做）

**联动投递（S4）。** 用户的设想是「批量保存填好的表单快照，使用者确认之后再提交」。这个设想的前半段和 §7.2 完全一致（`form_fills` 表和 `forms/plan.ts` 的 `willSubmit: false` 就是为它准备的）；分歧只在最后一下由谁点。给出的建议是**确认之后仍由人点提交**，理由两条：① 你确认的是「值」，而页面在确认到提交之间会变（动态字段、会话过期、验证码），工具点下去时和你确认时看到的不一定是同一张表；② campus-apply 作者自己的数据：单公司投递 16–19 分钟里填表只省 2–3 分钟，自动点提交省下的是最少的那一下，担的是最大的风险。这条要改的话改 DESIGN §7.2，不在代码里悄悄放开。等 A–C 做完、主线用真数据跑通之后再开 S4，届时按 plan §S4.3 的方向做 Native Messaging + Unix socket 转发，不做第二个开库进程。

**S3.1 readiness、S2.3 备战包。** 已经和用户说定顺序：先用真数据跑一遍主线，再做这两项。本工单不动 `session.ts` 的反向边。

**S4.5 表单里的三类字段接入。** 批次 A 只改分类规则表，不接任何入口。

---

## 6 完工标准

- 四个提交都在，`pnpm check` 全绿，测试数比 1061 多
- `--ui-check` 对真实数据目录通过，「路径泄漏 无」
- 三张截图看过：`facts`（1180x2400，三段记录编辑器 + 实习意向拍全）、`resume`（BOSS 文案那段有内容 —— 真数据没有已确认主张，所以用 `ASSIT_DATA_DIR` 指一个用测试夹具造出来的临时目录拍）、`review.recordings`（引擎状态行 + 云端菜单）
- DESIGN §8.5 与 CLAUDE.md 边界那条已改，且 `grep -rn "云端兜底" packages apps docs/DESIGN.md CLAUDE.md` 只剩 §8.5.1 模拟面试听写那一处
- plan.md §S1.5 和 §S3.3 各追加一段执行记录（做了什么、验收哪几条有断言、还缺什么），格式照 S1 盘点那几段
