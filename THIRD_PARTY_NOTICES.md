# 第三方来源与许可

这个仓库里**没有拷贝任何第三方代码**。下面记的是「参考了什么、参考了哪一部分、
它是什么许可」——放在这里是为了两件事：能查证，以及将来真要 vendor 代码时
有一处现成的登记簿。

判定口径只有一条：**没有 LICENSE 文件 = 保留所有权利。** 不等于「随便用」，
也不等于「注明出处就行」。所以下面每一项都写明许可，没有许可的一律不参考、
不引用、不进仓库。

## 设计与做法

### tt-a1i/archify — MIT

<https://github.com/tt-a1i/archify>

读源码后确认：**archify 不解析代码**，拓扑由 agent 写成类型化 JSON 交给它，
它做的是 schema 校验、布局约束和渲染。所以「用它来解析项目结构」不成立。
实际借鉴的是三条做法，实现在 `packages/core/src/repomap/map*.ts`：

| 借鉴 | 我们的实现 |
|---|---|
| 类型化 IR + 带 `supportedFixes` 的可修复诊断 | `MapDiagnostic`、`validateMap`，加一轮修复回合 |
| 证据钉死在 40 位 commit SHA 上（`git cat-file -t` 必须是 blob，行号不得越界） | `verifyAtRevision` |
| `link_mode: local-only`（私有仓库照常本地核验，不生成外链） | `CodeMap.repo.link_mode` |
| 源码路径安全规则（拒绝绝对路径、`..`、`.git`、反斜杠、控制字符） | `unsafeSourcePath` |

**一处是反着用的**：archify 的节点由 agent 撰写；我们的节点和边一律来自
`analyzeStructure`，模型只能贴标签、分类、分层、排序。理由见
`docs/DESIGN.md` §1.5.1。

## 简历模板版式

十套内置模板全部是重写的，吃 `ResumeDoc` 这个内容模型。参考的是**版式取舍**
（双栏怎么分、小标题怎么排、留多少白），不是源码——那些 `.cls` / `.html`
各自绑着自己写死的内容和一套宏，拿过来仍然要整个重写，留下的只会是一个
既背着许可义务、又随上游漂移的复制品。

清单来源：[dyweb/awesome-resume-for-chinese](https://github.com/dyweb/awesome-resume-for-chinese)

| 模板 | 版式参考 | 许可 |
|---|---|---|
| `minimal` | [crispgm/resume](https://github.com/crispgm/resume) | MIT |
| `sidebar` | [Lxxyx/LxxyxResume](https://github.com/Lxxyx/LxxyxResume) | MIT |
| `timeline` | [zhaoky/flqin](https://github.com/zhaoky/flqin) | MIT |
| `compact` | [NewFuture/CV](https://github.com/NewFuture/CV) | MIT |
| `tex-deedy` | [dyweb/Deedy-Resume-for-Chinese](https://github.com/dyweb/Deedy-Resume-for-Chinese) | Apache-2.0 |
| `tex-bar` | [billryan/resume](https://github.com/billryan/resume) | MIT |
| `tex-formal` | [hijiangtao/resume](https://github.com/hijiangtao/resume) | MIT |
| `tex-plain` | [geekplux/cv_resume](https://github.com/geekplux/cv_resume) | MIT |
| `tex-dense` | [luooofan/resume](https://github.com/luooofan/resume) | MIT |

`classic` 没有参考来源，是这个项目自己的。

### 查过但**没有采用**的（无 LICENSE）

这几个在清单里很显眼，star 也高，但仓库里没有 LICENSE 文件。默认保留所有权利，
因此没有参考、没有引用：

- CyC2018/Markdown-Resume（3.4k★）
- OrangeX4/Chinese-Resume-in-Typst（956★）
- liweitianux/resume（849★）
- xriley/Orbit-Theme（820★）
- yujiangshui/about-me、ckjbug/Resume、mcc108/resume、guanpengchn/markdown-resume、
  nuterian/resume、DreamBroke/resume-master、Horldsence/resume_template、
  kodyyu1126/Chinese-resume-template-{work,postgraduate}

其中 fky2015/resume-ng 是 LPPL-1.3c（自由许可，但改动后需改名），当前未采用。

## 运行时依赖

运行时依赖的许可见 `pnpm licenses list`。LaTeX 引擎（tectonic / XeLaTeX）和
中文字体都是**用户本机安装的**，不随本项目分发。
