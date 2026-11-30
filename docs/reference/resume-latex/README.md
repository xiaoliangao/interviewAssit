# 四套简历模板的 LaTeX 原版（只作版式参照）

2026-11-29 用 LaTeX 原版和同一份假数据排出来的结果。第 1 步要照这些版式用 Typst 重写，**只照版式，不复制代码**。

| 目录 | App 里的 key | 名称 | 原仓库 | 许可 |
| --- | --- | --- | --- | --- |
| `twocol/` | `twocol` | 双栏 | dyweb/Deedy-Resume-for-Chinese | Apache-2.0 |
| `modern/` | `modern` | 现代 | geekplux/cv_resume（基于 moderncv） | MIT |
| `classic/` | `classic` | 经典（默认） | hijiangtao/resume | MIT |
| `timeline/` | `timeline` | 时序 | liweitianux/resume | 类文件 LPPL 1.3c |

每个目录里：

- `main.tex` / `main.pdf`：普通样例
- `main-prev.tex`：预览版，要点和待核实数字包了 `cv://item/…`、`cv://claim/…` 链接
- `main-long2.*`：超长样例；`-d1`、`-d2` 是收紧一档、两档
- `.cls` / `.sty` / `LICENSE`：原版的类文件和许可

`gen4.py` 里的 `D` 是样例数据（`long`、`long2` 两档加长），`tex()` 和 `ts()` 是当时的转义写法（`ts()` 是 Typst 字符串字面量的转义）。`four.png` 是四套的缩略图。
