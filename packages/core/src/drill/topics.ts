import { ALGO_CATEGORY } from '../kb/layout.js';
import { SYLLABUS } from './syllabus.js';

/**
 * 一份笔记属于提纲里的哪一块（DESIGN §9.7「从知识库出题」）。
 *
 * 知识库是用户自己的文件夹，怎么排的都有：llm-wiki 的 concepts/ sources/、Obsidian 按科目分的文件夹、
 * 一整份下载下来的 JavaGuide / 小林 coding、一题一个文件的力扣题解。没法要求它长成某个样子，
 * 所以按笔记自己带的信号认 —— **不调模型**：
 *
 *   1. frontmatter 的 category 本身就是提纲里的一块 → 用它
 *   2. 路径里的文件夹（从最里面那层往外）、frontmatter 的 category、标签（一个一个按写的先后）、标题、文件名，
 *      依次拿去对关键词表，第一个对上的算。标签在前：那是作者自己写的归类，标题「Reranker（重排序）」读起来像浏览器的重排；
 *      标题在文件名前：文件名多半是小写的 slug，「react-framework」分不出是 ReAct 还是 React
 *   3. 在算法的文件夹里（algo / leetcode / 力扣 / 算法…）先对算法那张表，对不上归「算法与数据结构」
 *   4. 都对不上是 null —— 界面上用笔记所在的文件夹名当主题，不硬塞进提纲
 *
 * 从里往外是因为越里层越具体：`database/redis/redis-transaction.md` 先看到 redis，
 * 不会因为标题里有「事务」被归进 MySQL。认错了在「题源」里按文件夹改（drill/sources.ts），改的记在 App 自己的配置里
 */

/** ASCII 词按词边界认（`3_tcp`、`ai-coding` 也算），汉字词直接包含 */
function words(...ws: string[]): RegExp {
  const ascii = ws.filter((w) => /^[\x00-\x7f]+$/.test(w)).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const cjk = ws.filter((w) => !/^[\x00-\x7f]+$/.test(w));
  const parts = [
    ascii.length ? `(?:^|[^a-z0-9])(?:${ascii.join('|')})(?:[^a-z0-9]|$)` : '',
    cjk.length ? `(?:${cjk.join('|')})` : '',
  ].filter(Boolean);
  return new RegExp(parts.join('|'), 'i');
}

/** 顺序就是优先级：更具体的在前（消息队列、Redis 在 MySQL 前；并发在 Java 前） */
const CONCEPT_RULES: [string, RegExp][] = [
  // ReAct（推理 + 行动的 agent 范式）和 React 只差大小写：先按大小写认掉它，不然 agent 笔记归进前端框架
  ['大模型应用', /(?:^|[^A-Za-z])ReAct(?:[^A-Za-z]|$)/],
  ['消息队列', words('kafka', 'rocketmq', 'rabbitmq', 'pulsar', 'mq', '消息队列')],
  ['Redis', words('redis', '缓存穿透', '缓存击穿', '缓存雪崩')],
  ['MySQL', words('mysql', 'database', 'databases', '数据库', 'innodb', 'mvcc', 'binlog', 'redo log', 'redolog', 'undo log', 'undolog', '索引', '事务', '隔离级别', '回表', '分库分表', '慢查询')],
  ['并发与多线程', words('concurrent', 'concurrency', 'juc', 'aqs', 'cas', 'synchronized', 'volatile', 'threadlocal', '多线程', '并发', '线程池')],
  ['Java 与 JVM', words('java', 'jvm', 'hashmap', 'spring', 'springboot', 'mybatis', 'gc', 'collection', '垃圾回收', '类加载', '双亲委派', '反射', '泛型')],
  ['Go', words('go', 'golang', 'goroutine', 'gmp')],
  ['计算机网络', words('network', 'networking', 'tcp', 'udp', 'http', 'https', 'dns', 'osi', 'socket', '计算机网络', '三次握手', '四次挥手', '拥塞控制', '网络')],
  ['操作系统', words('os', 'operating-system', 'operating system', 'operatingsystem', 'epoll', '操作系统', '进程', '虚拟内存', '内存管理', '页表', '缺页', '死锁', '零拷贝', '内核态', '用户态', '文件系统')],
  ['Linux 与排查', words('linux', 'shell', 'bash', '线上排查', '故障排查')],
  ['分布式与微服务', words('distributed', 'microservice', 'microservices', 'rpc', 'dubbo', 'zookeeper', 'raft', 'paxos', '分布式', '微服务', '注册中心', '一致性哈希', '服务治理')],
  ['系统设计', words('system-design', 'system design', '系统设计', '高并发', '高可用', '限流', '秒杀', '短链', '架构设计')],
  ['JavaScript 基础', words('javascript', 'js', 'es6', 'typescript', '闭包', '原型链', '事件循环')],
  ['浏览器与性能', words('browser', '浏览器', '重绘', '回流', '首屏')],
  ['前端框架', words('vue', 'react', 'angular', '前端框架')],
  ['前端工程化', words('webpack', 'vite', 'babel', '前端工程化')],
  ['大数据与数仓', words('hadoop', 'spark', 'flink', 'hive', '数仓', '大数据')],
  ['SQL 实战', words('窗口函数', 'sql 实战')],
  ['大模型应用', words('ai', 'llm', 'llms', 'rag', 'agent', 'agents', 'mcp', 'a2a', 'prompt', 'embedding', 'langchain', 'langchain4j', 'spring-ai', 'springai',
    'transformer', 'lora', 'rlhf', 'dpo', 'fine-tuning', 'finetuning', '大模型', '智能体', '提示词', '向量', '微调', '幻觉')],
];

const ALGO_RULES: [string, RegExp][] = [
  ['动态规划', words('dynamic-programming', 'dynamic programming', 'dp', 'knapsack', '动态规划', '背包')],
  ['二叉树', words('binary-tree', 'binary tree', 'tree', 'bst', '二叉树', '二叉搜索树')],
  ['链表', words('linked-list', 'linked list', 'linkedlist', '链表')],
  ['回溯', words('backtrack', 'backtracking', 'permutation', 'subset', '回溯', '排列', '组合', '子集')],
  ['图', words('graph', 'dijkstra', 'union-find', 'topological', '图论', '拓扑排序', '并查集', '最短路')],
  ['滑动窗口', words('sliding-window', 'sliding window', '滑动窗口')],
  ['二分查找', words('binary-search', 'binary search', '二分')],
  ['排序与堆', words('sort', 'sorting', 'heap', 'priority-queue', '排序', '堆')],
  ['栈与队列', words('stack', 'queue', 'monotonic', '单调栈', '栈', '队列')],
  ['数组与双指针', words('two-pointer', 'two-pointers', 'array', '双指针', '数组')],
  ['前缀和与差分', words('prefix-sum', 'prefix sum', '前缀和', '差分')],
  ['哈希与计数', words('hash', 'hashing', '哈希')],
  ['字符串', words('string', 'strings', '字符串')],
  ['贪心', words('greedy', '贪心')],
  ['位运算与数学', words('bit', 'math', '位运算', '数学')],
];

const ALGO_DIR = /^(algo|algos|algorithm|algorithms|leetcode|lc|力扣|算法|题解|刷题|leetcode-.*)$/i;
const ALGO_TOPICS = new Set([ALGO_CATEGORY, ...SYLLABUS.filter((t) => t.kind === 'algorithm').map((t) => t.topic)]);
const SYLLABUS_TOPICS = new Set(SYLLABUS.map((t) => t.topic));

export function isAlgoTopic(topic: string | null | undefined): boolean {
  return !!topic && ALGO_TOPICS.has(topic);
}

export function isSyllabusTopic(topic: string | null | undefined): boolean {
  return !!topic && (SYLLABUS_TOPICS.has(topic) || topic === ALGO_CATEGORY);
}

export interface NoteTopic {
  /** 提纲里的一块；认不出是 null */
  topic: string | null;
  /** 这是算法笔记（在算法的文件夹里，或者认到了算法那张表） */
  algo: boolean;
}

export function classifyNote(rel: string, title: string, front: { category?: string | null; tags?: string[] } = {}): NoteTopic {
  if (front.category && isSyllabusTopic(front.category)) return { topic: front.category, algo: isAlgoTopic(front.category) };
  const segs = rel.split('/');
  const base = segs.pop()!.replace(/\.(md|markdown|txt)$/i, '');
  const algoCtx = segs.some((d) => ALGO_DIR.test(d)) || /(?:^|[^a-z])(leetcode|lc)\s*\d|力扣/i.test(`${base} ${title}`);
  const candidates = [...segs.reverse(), front.category ?? '', ...(front.tags ?? []), title, base];
  const rules = algoCtx ? [...ALGO_RULES, ...CONCEPT_RULES] : CONCEPT_RULES;
  for (const c of candidates) {
    if (!c) continue;
    for (const [topic, re] of rules) if (re.test(c)) return { topic, algo: isAlgoTopic(topic) };
  }
  return algoCtx ? { topic: ALGO_CATEGORY, algo: true } : { topic: null, algo: false };
}

/** 认不出主题时界面上叫它什么：所在的那层文件夹名；根上的叫「其它」 */
export function folderTopic(rel: string): string {
  const segs = rel.split('/');
  return segs.length > 1 ? segs[segs.length - 2]! : '其它';
}

/**
 * 一道算法题按题名归哪一块（「力扣 104. 二叉树的最大深度」→ 二叉树）。认不出是 null。
 * 笔记整篇讲一个套路时用笔记的主题；一篇题单里列着几十道题、笔记本身只认到「算法与数据结构」时，按题名再认一次
 */
export function algoTopicOf(text: string): string | null {
  for (const [topic, re] of ALGO_RULES) if (re.test(text)) return topic;
  return null;
}
