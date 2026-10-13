// 事实库模板。放在 core 而不是 CLI：打包后的桌面应用没有命令行，
// 但它同样需要「缺了就补一份带注释的模板」这个能力 ——
// 而模板内容必须只有一份，两份必然漂移。
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, paths } from '../util/paths.js';

const PROFILE = `# 结构化档案 —— 登记性事实
#
# 这个文件里的每一个值都会被【原样照抄】到简历和网申表单里，
# 永远不会经过改写模型。写错了就是错的，所以照抄真实信息。
#
# 叙事性内容（"我做了什么、做得怎么样"）不写在这里，写在 claims/ 里。

fields:
  name.zh: 张三
  name.en: San Zhang
  phone: "13800000000"
  email: you@example.com
  city: 杭州
  github: https://github.com/yourname
  # website: https://yourblog.dev
  # ethnicity: 汉族
  # marital: 未婚             # 未婚 | 已婚 | 保密
  # hukou: 浙江 杭州          # 户口所在地。和籍贯（hometown）是两个字段，国企表单分开问
  # wechat: your_wechat_id

records:
  education:
    - school: 某某大学
      degree: 本科          # 大专 | 本科 | 硕士 | 博士 | 其他
      major: 计算机科学与技术
      start_at: 2016-09
      end_at: 2020-06
      is_statutory: true    # 统招。国内表单里是独立字段，如实填

  employment:
    - company: 杭州某某科技有限公司    # 全称，不是简称 —— 表单和背调用全称
      department: 交易平台部
      title: 高级后端工程师
      city: 杭州
      start_at: 2021-03
      end_at: null
      is_current: true

  certificate: []
    # - name: AWS Certified Solutions Architect – Associate
    #   issuer: Amazon Web Services
    #   issued_at: 2023-05-10
    #   expires_at: 2026-05-10   # 过期证书会被渲染层直接剔除

  language: []
    # - language: 英语
    #   exam: CET-6
    #   score: "540"

  award: []

# 期望不属于档案 —— 它随岗位而变。这里只是默认值，每次投递可覆盖。
preferences:
  expected_salary_min: 45000
  expected_cities: [杭州, 上海]
  available_from: 2026-10-01
  willing_relocate: false
  # 实习意向。决策字段：填表时只会提示你，不会替你填
  # intern_days_per_week: 4   # 每周可实习天数，1–7
  # intern_months: 6          # 可实习月数
  # accept_adjustment: true   # 接受岗位 / 城市调剂
`;

const CLAIM = `{
  "id": "claim-example-001",
  "source_fact": "重构订单服务的库存扣减逻辑，解决大促期间的超卖问题",

  "candidate_wording": "重构订单服务库存扣减链路，以分布式锁 + 幂等令牌替换原有乐观锁重试，消除大促并发下的超卖",

  "responsibility_level": "主导方案或交付",

  "verification_status": "待确认",

  "boundary": "方案设计与核心实现由我完成；压测由 QA 团队执行；上下游改造由另外两位同事配合",

  "visibility": "private",

  "code_evidence": {
    "repo": "org/order-service",
    "prs": ["#412", "#430"],
    "commits": ["a1b2c3d", "e4f5g6h"],
    "files_touched": ["internal/inventory/deduct.go", "internal/inventory/lock.go"],
    "modules": ["internal/inventory"],
    "loc": { "added": 340, "deleted": 180 },
    "author_share_in_pr": 0.86,
    "is_core_path": true,
    "visibility": "private"
  },

  "interview_details": {
    "decision": "为什么用分布式锁而不是数据库乐观锁：热点 SKU 下乐观锁重试率超过 40%，尾延迟不可接受",
    "difficulty": "热点 SKU 的锁争用；锁超时与业务超时的关系",
    "verification": "压测 5k QPS 持续 10 分钟，超卖数 0，P99 从 820ms 降到 210ms",
    "result": "上线后连续 3 个月零超卖工单"
  },

  "metrics": [
    { "name": "超卖工单", "before": null, "after": 0, "unit": "单/月", "status": "待补" },
    { "name": "P99 延迟", "before": 820, "after": 210, "unit": "ms", "status": "已确认" }
  ],

  "allowed_uses": [],
  "tags": ["Go", "分布式锁", "高并发", "订单"],
  "risk_notes": "before 的超卖工单数缺失，需要翻工单系统确认",
  "last_verified": null
}
`;

const REPOS = `# 项目解析要扫的仓库。只填你手选的 3–5 个，别全量 ——
# 全量扫的结果是一堆你自己都不想写进简历的噪音候选。
#
# 填完跑：
#   assit authors <local_path>   # 看这个仓库里有哪些 git 身份，把你用过的抄进 authors
#   assit scan                   # 结构层 + 归因层 + 求交（不调模型）
#   assit propose --repo <name>  # 解读并生成候选主张（调模型，受 visibility 拦截）

repos: []
  # - full_name: org/order-service
  #   local_path: /Users/you/code/order-service
  #
  #   # 决定这个仓库的代码能不能发给云端模型。路由层按它强制拦截，不是标签。
  #   # private/nda 的仓库没有本地模型就跑不了 propose —— 这是设计如此。
  #   visibility: private
  #
  #   # 你在这个仓库用过的 git 身份（邮箱或姓名）。**不填归因结果就是空的。**
  #   # 人在不同公司、不同时期用不同邮箱是常态，把用过的都列上。
  #   authors: ["you@company.com", "you@gmail.com"]
  #
  #   # 可选：只看这个日期之后的提交。老仓库全量扫会把早年的练手代码算进来。
  #   since: "2021-01-01"
  #   exclude: ["docs", "scripts/legacy"]
`;

const SOURCES = `# 岗位采集源。三类，风险递增。
#
#   ATS（greenhouse / lever / ashby / jsonld）  公开无登录，零风险
#   api / feishu                               大厂自建站、飞书招聘官网的公开接口，零风险
#   cdp                                        要登录的平台（BOSS / 51job / 猎聘 / 智联）
#                                              应用里用内置浏览器读页面（目前只有 BOSS），
#                                              命令行接管你自己的浏览器被动旁听。**有平台风险，默认关**
#
# 不想碰要登录的平台：\`assit ingest\` 手动粘一份 JD，走的是**完全一样**的下游处理。
#
# 哪家公司走哪条路：assit registry
# 直接生成下面的片段：  assit registry --emit-sources --keywords "后端,Go"
#
# 配好后跑：assit collect  →  assit score
# 看健康度：assit sources

sources: []

  # 大厂自建招聘站（见 assit registry）
  # - id: tencent
  #   platform: api
  #   adapter: tencent
  #   keywords: ["后端", "Go"]
  #   pages: 3
  #
  # - id: bytedance
  #   platform: api
  #   adapter: bytedance
  #   keywords: ["后端"]
  #   # 字节的接口对非浏览器 UA 直接返回 405，不开这行就采不到。
  #   # 默认不开是因为「UA 如实声明」是这个项目的一条原则 ——
  #   # 改它应该是你的一次明确选择，写在这里、进 git、事后还能看到。
  #   browser_ua: true

  # 外企与出海公司大量使用 Greenhouse / Lever / Ashby，接口干净且稳定
  # - id: greenhouse:acme
  #   platform: greenhouse
  #   board: acme          # boards.greenhouse.io/<board> 里的那个名字
  #
  # - id: lever:acme
  #   platform: lever
  #   company: acme        # jobs.lever.co/<company>
  #
  # - id: ashby:acme
  #   platform: ashby
  #   board: acme

  # 通用通道：任何输出 schema.org JobPosting 的页面都能抓 ——
  # Moka、北森、以及大量大厂自建招聘站都会输出（因为要被 Google for Jobs 收录）。
  # 与其逐个逆向各家 ATS 的私有接口（没有兼容承诺、随时会变、每家都要单独写），
  # 不如吃这个公开标准。
  # - id: jsonld:acme-careers
  #   platform: jsonld
  #   company: 某某科技有限公司   # 页面没写公司名时的兜底
  #   urls:
  #     - https://careers.acme.cn/jobs/123
`;

const RUBRIC = `# 打分规则。rubric_version 由这个文件的内容 hash 派生 ——
# 不要手写版本号，手写的一定会忘记改，然后你就有两套规则产出的分数
# 共用一个标签，永远对不上账。
#
# 打分是「这个岗位对你合不合适」，不是「这个岗位好不好」，
# 所以下面 profile 那一段写的是**你**。

note: v1

profile:
  # 实习 | 校招 | 社招。**这一栏会改变打分口径，不只是个标签：**
  # 选实习或校招时，「工作年限」那一维不参与打分（应届生没有年限可比），
  # 而且 JD 里写明是另一类的岗位会被沉底。
  seeking: 社招

  degree: 本科              # 大专 | 本科 | 硕士 | 博士
  exp_years: 5
  cities: [杭州, 上海]
  accept_remote: true

  salary_floor_yuan: 45000  # 月薪下限：低于它这一项记 0 分
  salary_target_yuan: 65000 # 月薪目标：到这个数这一项满分

  # 你的技术栈。打分时和 JD 的要求求交。
  # 写你真能扛住追问的，不是你听说过的。
  #
  # **可以是空的**（非技术岗位、或者还没想好）：空 = 这一维不参与打分，
  # 权重分给其他维度。注意这和「JD 里没有技术词」不是一回事 ——
  # 后者是评不了、要封顶，前者只是对你不适用。
  stack: [go, redis, mysql, kubernetes, kafka, docker, linux]

  # 你要投的职能族。空数组 = 不限。
  # 强烈建议填：一个销售岗的 JD 里没有任何技术词，core_stack 会被判 unknown
  # 而排除出分母，剩下的通用维度碰巧都匹配 —— 于是它拿 80 分排在你的后端岗前面。
  target_roles: [backend, sre, architect, swe, fullstack]

  acceptable_schedules: [双休, 弹性]

# 各维度权重。未披露的维度不计入分母，所以这里的总和不一定是 100。
weights:
  core_stack: 40
  experience: 15
  salary: 15
  location: 10
  schedule: 10
  company: 10
  education: 10           # JD 写「学历不限」或你没填学历时，这一维自动不参与

# 按招聘类型分档的权重。写了哪一档就覆盖上面那一套，没写的档沿用上面的。
#
# 为什么要分档：三档看的根本不是同一组东西。在校找实习的人最在意
# 「会不会耽误上课」——地点和作息是决定性的，而技术栈深度本来就是去了才学的；
# 社招恰好相反，技术栈是硬通货，地点和作息你已经能自己安排。
# 三档共用一套权重的结果是其中两档的排序永远在将就。
#
# 注意「工作年限」在实习和校招下是自动不参与打分的（应届生没有年限可比），
# 所以这里写不写 experience 都一样，留 0 只是为了让这件事在文件里看得见。
weights_by_seeking:
  实习:
    core_stack: 25        # 去了才学，不该是筛选的大头
    experience: 0         # 自动不参与，写 0 只为显式
    salary: 10            # 实习日薪差距没那么大
    location: 25          # 要能通勤，不能耽误上课
    schedule: 25          # 同上，这两维在实习阶段是决定性的
    company: 15           # 平台名气对第一段经历的价值更高
    education: 20         # 实习卡在读年级和学校，这一维分量重

  校招:
    core_stack: 35        # 笔试面试真考，但还没到社招那个深度
    experience: 0
    salary: 20            # 开奖差距很大，值得看
    location: 15
    schedule: 10
    company: 20           # 第一份工作的平台决定了后面几年的起点
    education: 25         # 校招卡学历最狠，很多岗位直接写死

  社招:
    core_stack: 40        # 硬通货
    experience: 15
    salary: 15
    location: 10
    schedule: 10
    company: 10
    education: 5          # 有经验之后学历的权重明显下降

# 硬门槛。不过**不淘汰**，只标记 hard_gaps 并沉底 ——
# JD 的门槛常常是虚标的，真去聊了往往也能谈。
hard_gates:
  - key: role_family        # 不是你那一行的岗位，沉底
  - key: education
  - key: exp_years_min
    slack: 1                # 要 5 年而你 4 年，仍算通过

# 封顶规则。when 是封闭枚举，不是可写表达式：
#   core_stack_below_half | core_stack_zero | hard_gate_failed
#   outsourcing_likely | schedule_bad | salary_below_floor | coverage_low
# label 会**原样显示在界面上**（「封顶规则「X」把分数从 90 压到 55」），
# 所以写人话，不要写标识符。when 那一栏才是给程序看的。
caps:
  - label: 核心技术栈命中不到一半
    when: core_stack_below_half
    final_score_max: 55
  - label: 八成是外包或驻场
    when: outsourcing_likely
    threshold: 0.6
    final_score_max: 50
  - label: 作息不能接受
    when: schedule_bad
    final_score_max: 45
  - label: 岗位类型不对口
    when: role_mismatch
    final_score_max: 25
  - label: 评不了：JD 没写技术栈
    when: core_stack_unknown
    final_score_max: 40
  - label: 招聘类型不对（你要实习，它是社招岗，反过来也一样）
    when: hire_type_mismatch
    final_score_max: 20

# 未知维度不计入分母。记 0 分等于对信息披露少的岗位加负分 ——
# 而那恰好是你最该警惕的一批岗位。
unknown_policy: exclude_from_denominator
`;

const FACTS_README = `# 事实库

这个目录是整个项目里**唯一不可重建的数据**。代码没了可以重写，采集来的岗位没了可以重采，
这里面的东西没了就真没了。

建议把它做成一个独立的私有 git 仓库：

    cd data/facts
    git init
    git add -A && git commit -m "初始事实库"
    git remote add origin <你的私有远端>
    git push -u origin main

主仓库的 .gitignore 已经把整个 data/ 排除掉了，所以这里的 git 不会和主仓库打架。

## 文件说明

| 文件 | 是什么 | 能否被模型改写 |
|---|---|---|
| profile.yaml | 登记性事实：姓名、学历、公司全称、证书 | **否，只能照抄** |
| claims/*.json | 叙事性资产：你做过什么、做到什么程度 | 措辞可改，责任等级不可改 |
| repos.yaml | 项目解析要扫哪些仓库 | — |
| sources.yaml | 公开招聘接口采集源 | — |
| rubric/*.yaml | 打分规则 | — |

改完跑 \`assit validate\`。
`;

/** 模板名 → 落到哪个文件。`--only` 用这些名字。 */
const TEMPLATES: Record<string, () => [string, string]> = {
  profile: () => [paths.profile, PROFILE],
  claim: () => [path.join(paths.claimsDir, 'claim-example-001.json'), CLAIM],
  repos: () => [paths.reposFile, REPOS],
  sources: () => [path.join(paths.facts, 'sources.yaml'), SOURCES],
  rubric: () => [path.join(paths.rubricDir, 'v1.yaml'), RUBRIC],
  readme: () => [path.join(paths.facts, 'README.md'), FACTS_README],
};

export const TEMPLATE_NAMES = Object.keys(TEMPLATES);

export interface ScaffoldResult {
  created: string[];
  /** 覆盖前备份到了哪里。事实库是手写的，覆盖它必须留后路 */
  backedUp: [string, string][];
}

export function scaffold(force: boolean, only?: string[]): ScaffoldResult {
  const names = only?.length ? only : TEMPLATE_NAMES;
  for (const n of names) {
    if (!TEMPLATES[n]) {
      throw new Error(`没有叫 ${n} 的模板。可选：${TEMPLATE_NAMES.join(' / ')}`);
    }
  }

  const created: string[] = [];
  const backedUp: [string, string][] = [];
  for (const n of names) {
    const [file, content] = TEMPLATES[n]!();
    const exists = fs.existsSync(file);
    if (exists && !force) continue;
    if (exists) {
      // 覆盖之前先留一份。这些文件是人手写的，里面可能是花了一小时整理的经历 ——
      // 一个 --force 就没了是不可接受的。备份不进 git（data/ 整个 gitignore）。
      const bak = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '').slice(0, 15)}`;
      fs.copyFileSync(file, bak);
      backedUp.push([file, bak]);
    }
    ensureDir(path.dirname(file));
    fs.writeFileSync(file, content, 'utf8');
    created.push(file);
  }
  return { created, backedUp };
}
