# 模型路由、本机推理、接入点与密钥

管 `models/`（含 `models/providers/`）、`util/secrets.ts` 的细节。硬规则在 CLAUDE.md「模型路由」一节。
2026-10-13 从 CLAUDE.md 原样搬来：日期、用户原话、踩过的坑一字未删。CLAUDE.md 里只留不变量和指向这里的一行。

## 模型路由：隐私是拦截，不是选项

`packages/core/src/models/`。统一接口是 `complete(task, messages, schema?)`，上层不该知道底下是 CLI 还是 API。

`max_visibility` 硬编码，设置页不提供放开的开关：`api:*` / `cli:*` 只能到 `public`，`local:*` 可到 `nda`。**`cli:*` 不是「本地」** —— 那些 CLI 照样把内容发到各自云端。

`router.ts` 的两种失败必须分开：`PrivacyBlocked`（有候选但都扛不住这个敏感级 → 去配本地模型）vs `NoProviderAvailable`（压根没有可用的 → 去配 key）。降级链里不合格的 provider 是**跳过**，不是「降级到弱模型」；全都不满足就硬失败。**没配本地模型时私有仓库解析硬失败是正确行为，不是故障。** 保密级的 `NoProviderAvailable` 不说「去配 key」—— 配云端 key 救不了 nda，它指向设置里的「本机推理」；两种错误都带 `localDown`（链上选过、但此刻连不上的本机接入点），好把「没装」和「装了没开」说成两句话。

**本机推理没有内置接入点（2026-10-04）。** 以前 `registry.ts` 里写死一个 `local:ollama`、模型 `qwen2.5-coder:7b`（可被 `ASSIT_OLLAMA_MODEL` 覆盖），所有任务的默认路由都指着它。机器上什么都没装时，设置页照样列着「local:ollama　qwen2.5-coder:7b　没装」—— 像一个配好了却坏掉的接入点，还点名了一个用户从没选过的模型，用户因此问「我本机有 qwen 吗」。现在：

- **注册表里只有你配过的东西**，空配置就是空注册表、空路由表（`routesWithConfig` 返回 `{}`，任务不在表里 = `NoProviderAvailable`）。`DEFAULT_PROVIDERS` / `DEFAULT_ROUTES` 已删，任务清单看 `ALL_TASKS`
- `models/local.ts` 探两家默认端口：Ollama 的 `127.0.0.1:11434/api/tags`、LM Studio 的 `127.0.0.1:1234/v1/models`。**只认这一家自己的返回形状**（端口上随便什么回了 200 不算），嵌入模型按名字筛掉（挑了它第一次生成就失败）。探测在 `settings:read` 里跑，**从不写配置、从不替人挑模型**
- 人在那一行亲手挑了模型才写进 `providers.yaml`（`providers:use-local`，写之前现探一次、只收此刻真有的模型名）：`protocol: openai`、回环地址、`local_engine` 同时写上 —— 那一下点击就是「引擎声明」，系统照样证实不了端口后面不是中转。两家都走 OpenAI 兼容口，原来那个走 Ollama 原生 `/api/chat` 的 provider 删了
- 改过端口的 Ollama、vLLM、llama.cpp 不猜，走「加一个接入点」手填回环地址并声明引擎
- 本机接入点的 `isAvailable` 现在真去问一下 `/models`（任何 HTTP 回应都算开着）。以前一律回 true，Ollama 没开时路由照样选中它，报出来的是一句 `fetch failed`
- **`ASSIT_OLLAMA_MODEL` / `OLLAMA_HOST` 不再读。** 理由同当年删 `api:anthropic`：环境变量是看不见的配置 —— 双击打开的 .app 读不到你 shell 里的变量，同一份配置在终端和应用里是两个答案，而设置页上什么都看不出来。CLI 用 `assit providers --use-local <ollama|lmstudio> --model <名字>` 选

手动配的接入点只有 `openai` / `anthropic` 两种协议。**key 存在数据目录的 `secrets/secrets.json`，不进系统钥匙串**（2026-10-04 用户要求；和邮箱密码、GitHub 令牌同一个文件，见「边界」）：目录 0700、文件 0600、先写临时文件再改名；**不放 `config/`** —— 那个目录进备份，key 不该跟着备份包走，也不进 `providers.yaml`（人会去看、会贴给别人）。`tests/secrets.test.ts` 拿备份包逐个文件找它。改之前存的是钥匙串，而 `security add-generic-password … -w` 把 `-w` 放在最后的意思是**交互式输两遍**：管道里只喂一行，第二遍读到 EOF 对不上，最后**存进去一个空密码、照样退出 0** —— 设置页说「已保存」，每个请求都不带鉴权，用户填了 key 却用不了就是这个。旧版本真存上了的照样读得到：文件里没有时回头看一眼钥匙串，读到就搬进文件、把钥匙串里那条删掉。

**模型服务回了非 2xx 抛 `ProviderHttpError`**（`models/http-error.ts`，2026-10-05）：消息是一句人话（额度不足 / 密钥无效 / 找不到模型 / 请稍后再试），
带 `status` 和 `retryable`，原文留在 `detail` 不上屏。以前原样抛「api:oai 403: {"error":…」，网申助手侧栏把那串 JSON 印成红字。
**额度不足要按正文认**：OpenAI 是 429 insufficient_quota，one-api / new-api 这类中转是 403 insufficient_user_quota（用户那一家），也有 402 ——
只按状态码判，403 会说成「密钥不对」、429 会被当成限流重试。设置里「测试连接」的说明（`probe.ts` 的 `explain`）同一条判断。

**openai 协议的参数按服务端点名的改**（`providers/openai.ts`，2026-10-04）：新一代 OpenAI 模型（用户那个就是）不认 `max_tokens`、要 `max_completion_tokens`，有的只认默认 temperature，400 里会点名是哪个参数；DeepSeek / Ollama 这些兼容口反过来只认 `max_tokens`。所以不按模型名猜：先照老写法发，被点名拒绝了只改那一处再发，按「地址 + 模型」记住。**设置里的「测试连接」走同一条路**（`postChat`）—— 它以前自己拼请求，生成修好了它照样 400、还说「多半是模型名不对」。改成 `max_completion_tokens` 时上限至少给 8000 —— 推理模型想的那一截也算在里面，照原样给 300 常常想完就没额度、回一个空答案；一个字都没出来就报「被长度上限截断」，不回空字符串。敏感级由**地址和声明的引擎身份共同决定**，两个都要：

- **地址**：只认字面量回环（`127.0.0.1` / `localhost` / `::1`），不做 DNS 解析、不认 LAN 段
- **身份**：还得声明这个端口上跑的是哪个本机推理服务（`local_engine`：ollama / lmstudio / vllm / llamacpp / other）

**回环地址是必要条件，不是充分条件。** `127.0.0.1:8080` 上跑的可能是 Ollama，也可能是 LiteLLM / one-api / 一条 SSH 隧道 —— 后者把请求原样转给云端，而两者从 URL 上一个字都不差。只按地址判的话，私有仓库代码、面试回答、录音转写（全是 `nda`）会经中转发到云上，界面上却写着「保密」—— **比没有拦截更糟，它给了假的安心**。

没声明引擎的回环地址按 `api:` 算，不是 `local:`（`local:` 这个前缀在路由里的含义就是「够得上 nda」，让它名不副实会让整条规则失去意义）。这句声明系统证实不了 —— 中转完全可以伪装成 Ollama 应答 —— 但它把「你没想过这件事」和「你想过并确认了」分开了。同 §8.5 录音那条：**记下的是你的声明，不是一份证明。**

**云端接入点能到 `private`，但永远到不了 `nda`（2026-09-22）。** `ProviderEntry.accepts_private` 默认 false；打开之后那一个接入点的上限从 `public` 抬到 `private`，本机代码和面试回答就能走它了。

这条界线不是随手划的：**`private` 是你自己的东西，你有权决定它去哪；`nda` 是你对别人的承诺，不是你一个人能免除的。** 所以标了保密的仓库、保密级主张仍然只走本机推理服务，没有开关。录音转写是唯一另开的口子，而且不是开关：逐接入点单独声明 + 每次转写再确认一次，见「边界」。

按接入点声明，不做全局开关 —— 你可能信任自建的中转但不想让某家公有云拿到同样的东西；而一个「关掉隐私」的总开关只会被打开一次然后再没人想起来。

**仓库的可见级是能改的，而且它决定能用哪些模型。** 从 GitHub 拉的会带上真实可见性（public 的就是 `public`），接本地目录和压缩包默认按 `private` 算 —— 我们无从知道那份代码能不能外传。代码仓库面板里每行有一个选择器可以改。

## 密钥（摘自 CLAUDE.md「边界」）

- **密钥一个都不进系统钥匙串**（2026-10-04 用户要求「相关的密钥、key 之类的都不进 keychain，用一个 json 文件专门记录」）：模型 API key（`model:<id>`）、邮箱密码（邮箱地址）、GitHub 令牌（`github:pat`）、个人资料里的证件号码和紧急联系人（`profile:<字段>`，2026-10-05）都在 `<数据目录>/secrets/secrets.json`，`util/secrets.ts` 是唯一读写口。目录 0700、文件 0600、先写临时再改名，不进备份；DB 和配置文件里只存引用名。旧版本存在钥匙串里的读一次就搬进来、钥匙串里那条删掉（只读不写钥匙串，测试里一律注入假的）。**测试里没指 `ASSIT_DATA_DIR` 就碰这个文件当场抛错** —— 真出过一次：一个只读的测试顺手触发了搬家，改的是用户真的那一份
