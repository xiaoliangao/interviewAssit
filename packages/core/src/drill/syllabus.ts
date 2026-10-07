/**
 * 八股与算法的大纲（DESIGN §9.4）。
 *
 * 这里是提纲，不是题目。 区别很要紧：题目必须有来源（`questions.source_ref`
 * NOT NULL，见 §9.1），我不能凭空造一批「标准题」塞进你的库里 —— 那样你会
 * 以为自己在练真题，实际上在背我编的东西。
 *
 * 提纲的用处是另一件事：告诉你哪一块你一道题都没有。 库是空的时候，
 * 「今天到期 0 题」这句话毫无信息量；「MySQL 下面 6 个考点你一个都没覆盖」
 * 是可以立刻行动的。
 *
 * 考点怎么来的：就是这些方向上公开、稳定、几乎每场都会碰的问法。
 * 它会过时，所以它是一份能直接改的清单，不是写死在代码逻辑里的判断。
 */

/**
 * `coding` 是第三类：代码练习，来自技术学习路线（`tracks.ts`）。
 *
 * 它和 `algorithm` 不是一回事：算法题是「给定输入求输出」，
 * 代码练习是「写出一个能跑的东西，然后能答上追问」——
 * 一个考的是解题，一个考的是工程判断。混成一类的后果是
 * 练习队列里「实现 LRU」和「实现一把分布式锁」按同一个难度尺排序。
 */
export type QuestionKind = 'concept' | 'algorithm' | 'coding';

export interface SyllabusTopic {
  /** 同时是 questions.topic 的取值 —— 提纲和题库靠这个字符串对上 */
  topic: string;
  kind: QuestionKind;
  /** 适用的职能族（对应 jobs.role_family）。空 = 所有技术岗 */
  roles: string[];
  /** 这一块面试真的会问的点。数量本身就是「这块有多大」的度量 */
  points: string[];
}

const BACKENDISH = ['backend', 'fullstack', 'swe', 'architect'];

export const SYLLABUS: SyllabusTopic[] = [
  // ── 八股：通用基础 ──
  {
    topic: '计算机网络',
    kind: 'concept',
    roles: [],
    points: [
      'TCP 三次握手 / 四次挥手，以及为什么是三次和四次',
      'TCP 可靠传输：滑动窗口、拥塞控制、重传',
      'TCP 与 UDP 的取舍，什么场景选哪个',
      'HTTP/1.1 → HTTP/2 → HTTP/3 各解决了什么',
      'HTTPS 握手过程与证书校验',
      'DNS 解析全过程',
      '一个 URL 从回车到页面出来发生了什么',
      '跨域：同源策略、CORS、预检请求',
    ],
  },
  {
    topic: '操作系统',
    kind: 'concept',
    roles: [],
    points: [
      '进程与线程的区别，协程又是什么',
      '进程间通信的几种方式及各自代价',
      '虚拟内存、分页、缺页中断',
      '死锁的四个必要条件与破除办法',
      'CPU 调度策略',
      '用户态 / 内核态切换的开销来自哪里',
      'IO 多路复用：select / poll / epoll 的差别',
      '零拷贝是怎么省掉那几次拷贝的',
    ],
  },
  {
    topic: 'MySQL',
    kind: 'concept',
    roles: BACKENDISH.concat('data'),
    points: [
      'B+ 树索引结构，为什么不用 B 树 / 哈希 / 跳表',
      '聚簇索引与二级索引，回表是什么',
      '联合索引与最左前缀，索引失效的常见写法',
      '事务与四种隔离级别，各自会出现什么异常',
      'MVCC 与 undo log / read view',
      '锁：行锁、间隙锁、next-key lock、死锁排查',
      'redo log / binlog / 两阶段提交',
      '慢查询定位：explain 怎么看，索引怎么加',
      '分库分表的时机与代价，分页深翻页怎么办',
    ],
  },
  {
    topic: 'Redis',
    kind: 'concept',
    roles: BACKENDISH,
    points: [
      '五种基础类型与底层结构（ziplist / skiplist / quicklist）',
      '持久化：RDB 与 AOF，混合持久化',
      '过期策略与内存淘汰策略',
      '缓存穿透 / 击穿 / 雪崩，各自的解法',
      '缓存与数据库的一致性，双写与延迟双删的问题',
      '分布式锁：SETNX 的坑、Redlock 的争议',
      '主从复制、哨兵、Cluster 分片',
      '大 key / 热 key 的发现与治理',
    ],
  },
  {
    topic: 'Java 与 JVM',
    kind: 'concept',
    roles: BACKENDISH,
    points: [
      'HashMap 的结构、扩容、为什么 1.8 换成红黑树',
      'ConcurrentHashMap 的分段 / CAS 实现',
      'JVM 内存区域与对象创建过程',
      '垃圾回收：分代、三色标记、G1 与 ZGC 的差别',
      'GC 调优与一次 Full GC 的排查过程',
      '类加载机制与双亲委派',
      'synchronized 与 ReentrantLock，锁升级过程',
      'volatile、happens-before 与内存可见性',
      '线程池的参数、拒绝策略与踩过的坑',
    ],
  },
  {
    topic: 'Go',
    kind: 'concept',
    roles: BACKENDISH,
    points: [
      'GMP 调度模型',
      'channel 的实现与常见死锁',
      'slice 扩容与共享底层数组的坑',
      'map 的并发安全问题',
      'defer / panic / recover 的执行顺序',
      'GC 的三色标记与写屏障',
      'context 的取消传播',
      '内存逃逸分析',
    ],
  },
  {
    topic: '并发与多线程',
    kind: 'concept',
    roles: BACKENDISH,
    points: [
      '线程安全的三种实现路径：互斥、不可变、线程封闭',
      'CAS 与 ABA 问题',
      '原子类、读写锁、信号量、CountDownLatch',
      '生产者消费者与阻塞队列',
      '常见的并发 bug：竞态、可见性、指令重排',
    ],
  },
  {
    topic: '消息队列',
    kind: 'concept',
    roles: BACKENDISH,
    points: [
      'Kafka 的分区、副本、ISR',
      '消息丢失、重复、顺序的保证手段',
      '消费位点与重平衡',
      '削峰填谷与堆积的处理',
      '事务消息与最终一致性',
    ],
  },
  {
    topic: '分布式与微服务',
    kind: 'concept',
    roles: BACKENDISH,
    points: [
      'CAP 与 BASE，实际系统里怎么取舍',
      '一致性协议：Raft 的选主与日志复制',
      '分布式事务：2PC、TCC、本地消息表、Saga',
      '服务注册发现与负载均衡策略',
      '熔断、限流、降级的具体算法（令牌桶 / 漏桶 / 滑动窗口）',
      '幂等设计与分布式 ID',
      '链路追踪与可观测性',
    ],
  },
  {
    topic: '系统设计',
    kind: 'concept',
    roles: BACKENDISH,
    points: [
      '短链服务 / 秒杀 / 订单超时 / feed 流 / 排行榜',
      '容量估算：QPS、存储、带宽怎么算出来',
      '读写分离、缓存分层、异步化',
      '从单机到分布式的演进路径与每一步的触发条件',
    ],
  },
  {
    topic: 'Linux 与排查',
    kind: 'concept',
    roles: BACKENDISH.concat('data'),
    points: [
      'CPU 打满 / 内存泄漏 / 磁盘 IO 高 的排查路径',
      'top / vmstat / iostat / netstat / ss 各看什么',
      '一次线上故障你是怎么定位的（这题一定会问）',
      '常用文本处理：grep / awk / sed 组合',
    ],
  },

  // ── 八股：前端 ──
  {
    topic: 'JavaScript 基础',
    kind: 'concept',
    roles: ['frontend', 'fullstack'],
    points: [
      '原型链与继承',
      '闭包与作用域链',
      'this 绑定的五种情况',
      '事件循环：宏任务 / 微任务，Node 与浏览器的差别',
      'Promise 的实现与 async/await 的本质',
      '深浅拷贝、类型判断、隐式转换',
      'ES Module 与 CommonJS 的差别',
    ],
  },
  {
    topic: '浏览器与性能',
    kind: 'concept',
    roles: ['frontend', 'fullstack'],
    points: [
      '渲染流程：解析、布局、绘制、合成',
      '重排与重绘，怎么避免',
      '首屏优化的具体手段与度量指标（LCP / FID / CLS）',
      '缓存：强缓存与协商缓存',
      '跨域方案与 Cookie 的 SameSite',
      'XSS / CSRF 的原理与防御',
    ],
  },
  {
    topic: '前端框架',
    kind: 'concept',
    roles: ['frontend', 'fullstack'],
    points: [
      '虚拟 DOM 与 diff 算法',
      'React 的 fiber、调度与并发特性',
      'hooks 的闭包陷阱与依赖数组',
      '状态管理的选型与代价',
      'Vue 的响应式原理（2 与 3 的差别）',
      '组件通信与性能优化手段',
    ],
  },
  {
    topic: '前端工程化',
    kind: 'concept',
    roles: ['frontend', 'fullstack'],
    points: [
      '打包原理：依赖图、tree shaking、代码分割',
      'webpack 与 vite 的差别，为什么 vite 启动快',
      'babel / 类型系统 / lint 在流水线里的位置',
      'monorepo 与依赖管理',
    ],
  },

  // ── 八股：数据 ──
  {
    topic: '大数据与数仓',
    kind: 'concept',
    roles: ['data'],
    points: [
      '数仓分层（ODS / DWD / DWS / ADS）与各层职责',
      '维度建模：星型、雪花、缓慢变化维',
      'Hive / Spark 的执行原理与调优',
      '数据倾斜的成因与处理',
      'Flink 的窗口、水位线、状态与 exactly-once',
      '批流一体与 Lambda / Kappa 架构',
      '数据质量与血缘',
    ],
  },
  {
    topic: 'SQL 实战',
    kind: 'concept',
    roles: ['data', 'backend'],
    points: [
      '窗口函数：排名、同环比、累计',
      '留存 / 漏斗 / 连续登录的写法',
      'join 的执行方式与大表 join 优化',
      '行列转换与去重',
    ],
  },
  // 2026-10-07 加：用户的知识库一大半是 RAG / Agent / LLM，投的岗位 JD 里也越来越常见。
  // 提纲里没有这一块时，这些笔记全落进「提纲外」，覆盖看板对它们一个字都说不出来
  {
    topic: '大模型应用',
    kind: 'concept',
    roles: [],
    points: [
      'RAG 的完整链路：切分、向量化、召回、重排、生成，各环节的取舍',
      'Embedding 与向量检索：相似度、HNSW / IVF、混合检索',
      'Agent 的组成：规划、工具调用、记忆；ReAct 与 Plan-and-Execute',
      'Function Calling、MCP、A2A 各解决什么问题',
      'Prompt 工程：结构化输出、Few-shot、思维链',
      '幻觉从哪来、怎么缓解，怎么评估一个 LLM 应用',
      '微调还是 RAG：全量微调、LoRA、指令微调各在什么时候用',
      'Token、上下文窗口、成本与延迟的工程取舍',
    ],
  },

  // ── 算法 ──
  {
    topic: '数组与双指针',
    kind: 'algorithm',
    roles: [],
    points: ['对撞指针', '快慢指针', '原地移除与去重', '三数之和一类的枚举 + 收缩'],
  },
  {
    topic: '滑动窗口',
    kind: 'algorithm',
    roles: [],
    points: ['最长无重复子串', '最小覆盖子串', '定长窗口的统计', '窗口收缩的条件怎么定'],
  },
  {
    topic: '二分查找',
    kind: 'algorithm',
    roles: [],
    points: ['边界写法（左闭右闭 / 左闭右开）', '寻找左右边界', '旋转数组', '对答案二分'],
  },
  {
    topic: '前缀和与差分',
    kind: 'algorithm',
    roles: [],
    points: ['一维 / 二维前缀和', '和为 K 的子数组', '差分数组与区间修改'],
  },
  {
    topic: '哈希与计数',
    kind: 'algorithm',
    roles: [],
    points: ['两数之和一类', '字母异位词分组', 'LRU / LFU 的手写实现'],
  },
  {
    topic: '链表',
    kind: 'algorithm',
    roles: [],
    points: ['反转（迭代与递归）', '环的判定与入口', '合并与排序', '删除倒数第 K 个'],
  },
  {
    topic: '栈与队列',
    kind: 'algorithm',
    roles: [],
    points: ['单调栈（下一个更大元素、接雨水、柱状图最大矩形）', '括号匹配', '单调队列求窗口最值'],
  },
  {
    topic: '二叉树',
    kind: 'algorithm',
    roles: [],
    points: ['三种遍历的递归与迭代写法', '层序与变形', '最近公共祖先', '路径和一类', '二叉搜索树的性质与验证', '树形 DP'],
  },
  {
    topic: '图',
    kind: 'algorithm',
    roles: [],
    points: ['BFS / DFS 与连通分量', '拓扑排序与环检测', '最短路（Dijkstra / BFS）', '并查集'],
  },
  {
    topic: '回溯',
    kind: 'algorithm',
    roles: [],
    points: ['子集 / 组合 / 排列三件套', '去重的两种写法', '棋盘类（N 皇后、解数独）', '剪枝'],
  },
  {
    topic: '动态规划',
    kind: 'algorithm',
    roles: [],
    points: [
      '线性 DP：打家劫舍、最大子数组和',
      '背包：01 / 完全 / 多重，以及遍历顺序为什么不能反',
      '子序列：LIS、LCS、编辑距离',
      '区间 DP 与状态压缩',
      '股票买卖系列的状态机',
      '怎么从暴力递归推到 DP',
    ],
  },
  {
    topic: '贪心',
    kind: 'algorithm',
    roles: [],
    points: ['区间调度与合并', '跳跃游戏', '分发问题', '怎么论证贪心是对的'],
  },
  {
    topic: '排序与堆',
    kind: 'algorithm',
    roles: [],
    points: ['手写快排与归并', 'Top K 的三种做法', '堆的手写实现', '桶排序 / 计数排序的适用场景'],
  },
  {
    topic: '字符串',
    kind: 'algorithm',
    roles: [],
    points: ['回文（中心扩展与 DP）', 'KMP 与字符串匹配', '字典树', '大数与进制转换'],
  },
  {
    topic: '位运算与数学',
    kind: 'algorithm',
    roles: [],
    points: ['异或的性质与只出现一次的数字', 'lowbit 与状态压缩', '快速幂', '质数与最大公约数'],
  },
];

export function syllabusFor(kind: QuestionKind, roles: string[] = []): SyllabusTopic[] {
  return SYLLABUS.filter(
    (t) => t.kind === kind && (t.roles.length === 0 || roles.length === 0 || t.roles.some((r) => roles.includes(r))),
  );
}

/** 提纲里的考点总数 —— 用来算「这块你覆盖了多少」的分母。 */
export function pointCount(kind: QuestionKind): number {
  return SYLLABUS.filter((t) => t.kind === kind).reduce((n, t) => n + t.points.length, 0);
}
