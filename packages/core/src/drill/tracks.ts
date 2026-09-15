import type { Db } from '../db/index.js';
import { addQuestion, type AddQuestionResult } from './index.js';
import { customTracks } from './md-track.js';

/**
 * 技术学习路线（DESIGN §9.6）。
 *
 * 和 `syllabus.ts` 的分工：提纲回答「面试会考哪些块」，路线回答
 * 「这门技术我该按什么顺序学，每一段该练什么」。前者是横切的考点清单，
 * 后者是纵向的一条路 —— 你不会按「计算机网络 → 操作系统」的顺序学 Go。
 *
 * 三条边界：
 *
 * 1. 只存指针，不存内容。 下面每条 `reading` 都是一个链接。
 *    JavaGuide、卡码笔记、廖雪峰这些站的内容都是有版权的（多数明确写着
 *    非商业 / 禁止转载），把它们抄进仓库既违规又会立刻过时。
 *    链接指过去，内容永远是最新的那一份，而且作者拿到他该拿的流量。
 *
 * 2. 练习题面是自己写的，而且明说它不是面经真题。 `syllabus.ts` 里那条
 *    「我不能凭空造一批『标准题』塞进你的库里」同样适用：这里的 `exercises`
 *    是练习任务（写一段代码并能答出 checks 里的追问），入库时
 *    `kind='coding'`、`source_ref='track:...'`，和真实面经在库里分得清清楚楚。
 *
 * 3. 路线会过时，所以它是一份能直接改的数据。 不写进任何判断逻辑里。
 *
 * `checks` 那一栏是这份路线真正的价值所在：它不是「做完这道题」，
 * 是「做完之后你能不能答上这三个追问」。面试问的从来不是你写没写过，
 * 是你为什么这么写 —— 这和 §8.2 项目深挖是同一个形状。
 */

export interface ReadingRef {
  site: string;
  title: string;
  url: string;
}

export interface TrackExercise {
  /** 稳定 id。入库时写进 source_ref，所以改名会导致重复入库 —— 别改 */
  id: string;
  /** 任务。一句话说清要写出什么东西 */
  task: string;
  /** 做完之后该能答上来的追问。这才是练习的目的 */
  checks: string[];
  difficulty: 'easy' | 'medium' | 'hard';
}

export interface TrackStage {
  id: string;
  title: string;
  /** 入库时的 `questions.topic`。路线和题库靠这个字符串对上 */
  topic: string;
  /** 这一段要搞明白的事 */
  points: string[];
  reading: ReadingRef[];
  exercises: TrackExercise[];
}

export interface Track {
  id: string;
  label: string;
  /** 对应 rubric.profile.stack 里勾的词 —— 勾过的路线排前面 */
  stackTerms: string[];
  note: string;
  stages: TrackStage[];
}

// 站点入口（2026-09 核对过）。深链只写核对过的，不猜。
const JG = 'https://javaguide.cn';
const KAMA = 'https://notes.kamacoder.com';
const LXF = 'https://liaoxuefeng.com';

export const TRACKS: Track[] = [
  {
    id: 'go',
    label: 'Go',
    stackTerms: ['go'],
    note: '后端岗最常见的一条。并发和运行时是必问区，语法本身反而问得少。',
    stages: [
      {
        id: 'go-basics',
        title: '语法与工程化基础',
        topic: 'Go · 基础',
        points: [
          'slice 与数组的区别：扩容、共享底层数组带来的坑',
          'map 的使用与非并发安全',
          'new 与 make 分别返回什么',
          'interface 的两种底层结构（eface / iface）与 nil interface 陷阱',
          'defer 的执行顺序与参数求值时机',
          'panic / recover 能救什么、不能救什么',
          'go module、包可见性、目录布局',
        ],
        reading: [
          { site: 'Go 官方', title: 'A Tour of Go', url: 'https://go.dev/tour/' },
          { site: 'Go 官方', title: 'Effective Go', url: 'https://go.dev/doc/effective_go' },
          { site: '卡码笔记', title: 'Go 面试题（语言基础）', url: `${KAMA}/go/` },
        ],
        exercises: [
          {
            id: 'go-basics-1',
            task: '写一个函数，把一个大 slice 切出一小段返回给调用方，并让原来的大数组能被 GC 回收。',
            checks: [
              '为什么直接 return s[10:20] 会让整个底层数组活着',
              'copy 和 append 到新 slice 有什么区别',
              '什么时候这件事真的重要（举一个内存增长的场景）',
            ],
            difficulty: 'easy',
          },
          {
            id: 'go-basics-2',
            task: '写一段代码复现「nil interface 不等于 nil」：函数返回 error 接口，里面装的是一个 nil 的 *MyErr。',
            checks: [
              'iface 的 type 和 data 两个字段分别是什么',
              '怎么改才不会踩这个坑',
              '这个坑在真实代码里通常出现在哪种写法上',
            ],
            difficulty: 'medium',
          },
        ],
      },
      {
        id: 'go-concurrency',
        title: '并发',
        topic: 'Go · 并发',
        points: [
          'goroutine 与线程的差别，为什么能开十万个',
          'channel 的有无缓冲、关闭规则、select 与 default',
          'sync.Mutex / RWMutex / WaitGroup / Once 各自的适用场景',
          'context 的取消传播与超时',
          '数据竞争与 -race',
          'sync.Map 什么时候真的比 map + 锁快',
          '常见泄漏：goroutine 阻塞在无人接收的 channel 上',
        ],
        reading: [
          { site: 'Go 官方', title: 'Go 并发模式（blog）', url: 'https://go.dev/blog/pipelines' },
          { site: '卡码笔记', title: 'Go 并发编程面试题', url: `${KAMA}/go/` },
        ],
        exercises: [
          {
            id: 'go-conc-1',
            task: '写一个有界并发的抓取器：n 个 worker 共享任务 channel，外部 context 取消后立刻停，结果按输入顺序返回。',
            checks: [
              'channel 由谁关闭，为什么不能由接收方关',
              'context 取消之后 worker 是怎么退出的，会不会泄漏',
              '结果要保序，你是用有序写入还是最后排序，各自代价是什么',
            ],
            difficulty: 'medium',
          },
          {
            id: 'go-conc-2',
            task: '实现一个带超时和最大等待数的信号量（不用第三方库），并写一个 -race 能跑过的测试。',
            checks: [
              '为什么用带缓冲 channel 而不是 Mutex + 计数器',
              '超时返回后名额是怎么还回去的',
              '怎么构造一个能稳定复现竞争的测试',
            ],
            difficulty: 'hard',
          },
        ],
      },
      {
        id: 'go-runtime',
        title: '运行时与内存',
        topic: 'Go · 运行时',
        points: [
          'GMP 调度模型：P 的作用、work stealing、系统调用时发生什么',
          '逃逸分析：什么样的变量会跑到堆上',
          'GC：三色标记、写屏障、STW 出现在哪两段',
          'GOGC 与内存占用的关系',
          'map / channel / slice 的底层结构',
          '常见内存泄漏场景（time.Ticker 不 Stop、全局 map 只增不删）',
        ],
        reading: [
          { site: '卡码笔记', title: 'Go 底层原理（GMP / channel / map）', url: `${KAMA}/go/` },
          { site: 'Go 官方', title: 'Go GC 指南', url: 'https://go.dev/doc/gc-guide' },
        ],
        exercises: [
          {
            id: 'go-rt-1',
            task: '写一个会持续泄漏内存的小程序，用 pprof 找出泄漏点并修好，把两次 heap profile 都存下来。',
            checks: [
              'inuse_space 和 alloc_space 的区别，什么时候看哪个',
              '你是怎么从 profile 定位到具体那一行的',
              '修完之后怎么证明它真的不涨了',
            ],
            difficulty: 'hard',
          },
        ],
      },
      {
        id: 'go-engineering',
        title: '工程实践',
        topic: 'Go · 工程',
        points: [
          'table-driven 测试与 t.Run 子测试',
          'benchmark 怎么写才不被编译器优化掉',
          'error 包装（%w）与 errors.Is / As',
          '接口定义在消费方，不是实现方',
          '依赖注入与可测试性',
          'go vet / staticcheck / golangci-lint',
        ],
        reading: [
          { site: 'Go 官方', title: 'Go 测试与 benchmark', url: 'https://go.dev/doc/tutorial/add-a-test' },
          { site: 'Go 官方', title: 'Go Code Review Comments', url: 'https://go.dev/wiki/CodeReviewComments' },
        ],
        exercises: [
          {
            id: 'go-eng-1',
            task: '给一段依赖了时间和随机数的函数写测试，把它改造成可测的形态。',
            checks: [
              '时间和随机源你是怎么注入的',
              '为什么不直接在测试里 sleep',
              '改造之后接口变复杂了吗，这个代价值不值',
            ],
            difficulty: 'medium',
          },
        ],
      },
    ],
  },

  {
    id: 'java',
    label: 'Java',
    stackTerms: ['java', 'spring', 'spring boot', 'spring cloud'],
    note: '国内面得最细的一门。集合 / 并发 / JVM 三块几乎每场都问，而且会往源码里追。',
    stages: [
      {
        id: 'java-basics',
        title: '语言基础与集合',
        topic: 'Java · 基础与集合',
        points: [
          '== 与 equals，hashCode 的契约',
          'String / StringBuilder / 字符串常量池',
          '自动装箱与 Integer 缓存',
          'ArrayList 与 LinkedList 的取舍',
          'HashMap 的底层：数组 + 链表 / 红黑树、扩容、为什么容量是 2 的幂',
          'ConcurrentHashMap 在 1.7 与 1.8 的差别',
          '泛型擦除与它带来的限制',
        ],
        reading: [
          { site: 'JavaGuide', title: 'Java 基础常见面试题', url: `${JG}/java/basis/java-basic-questions-01.html` },
          { site: 'JavaGuide', title: 'Java 集合常见面试题', url: `${JG}/java/collection/java-collection-questions-01.html` },
          { site: '廖雪峰', title: 'Java 教程', url: `${LXF}/books/java/index.html` },
        ],
        exercises: [
          {
            id: 'java-basics-1',
            task: '自己实现一个简化版 HashMap（数组 + 链表 + 扩容），并写测试覆盖哈希冲突和扩容。',
            checks: [
              '扩容时为什么要重新分布，1.8 是怎么优化这一步的',
              '负载因子 0.75 这个数从哪来的',
              '如果 key 的 hashCode 全都一样会发生什么',
            ],
            difficulty: 'hard',
          },
        ],
      },
      {
        id: 'java-concurrent',
        title: '并发',
        topic: 'Java · 并发',
        points: [
          '线程状态与 sleep / wait / join 的区别',
          'synchronized 的锁升级：偏向 → 轻量 → 重量',
          'volatile 的两个语义：可见性与禁止重排',
          'AQS 与 ReentrantLock 的实现思路',
          '线程池七个参数、拒绝策略、为什么不建议用 Executors',
          'CAS 与 ABA 问题',
          'ThreadLocal 的内存泄漏成因',
        ],
        reading: [
          { site: 'JavaGuide', title: 'Java 并发常见面试题', url: `${JG}/java/concurrent/java-concurrent-questions-01.html` },
          { site: '卡码笔记', title: 'Java 面试题', url: `${KAMA}/java/` },
        ],
        exercises: [
          {
            id: 'java-conc-1',
            task: '用 ReentrantLock + Condition 实现一个有界阻塞队列，再用 synchronized + wait/notify 实现一遍。',
            checks: [
              '为什么 wait 要放在 while 循环里而不是 if',
              'signal 和 signalAll 什么时候必须用后者',
              '两种实现的可读性和性能差在哪',
            ],
            difficulty: 'medium',
          },
          {
            id: 'java-conc-2',
            task: '写一个会因为线程池参数配错而拖垮服务的例子（比如无界队列 + 慢任务），并给出修好的配置。',
            checks: [
              '无界队列为什么会让 maxPoolSize 形同虚设',
              '你的核心线程数是按什么算的',
              '拒绝策略选哪个，为什么',
            ],
            difficulty: 'medium',
          },
        ],
      },
      {
        id: 'java-jvm',
        title: 'JVM',
        topic: 'Java · JVM',
        points: [
          '运行时数据区各块放什么',
          '对象创建过程与内存分配（TLAB）',
          '垃圾判定：可达性分析与四种引用',
          '分代回收与常见收集器（G1 的 Region 思路）',
          '类加载过程与双亲委派',
          'OOM 的几种形态与各自的排查入口',
          'jstack / jmap / arthas 的用法',
        ],
        reading: [
          { site: 'JavaGuide', title: 'JVM 专题', url: `${JG}/java/jvm/` },
        ],
        exercises: [
          {
            id: 'java-jvm-1',
            task: '故意写出一个 OOM（堆、元空间、栈各来一个），用 jmap / MAT 定位，并把 GC 日志读懂。',
            checks: [
              '三种 OOM 的报错信息分别长什么样',
              '你从 dump 里怎么找到那个撑爆堆的对象',
              'Full GC 频繁但内存不降，说明什么',
            ],
            difficulty: 'hard',
          },
        ],
      },
    ],
  },

  {
    id: 'python',
    label: 'Python',
    stackTerms: ['python', 'django', 'flask', 'fastapi'],
    note: '数据、AI、后端都用得到。面试更重「工程化」和「你知不知道 GIL 意味着什么」。',
    stages: [
      {
        id: 'py-basics',
        title: '语言基础与数据结构',
        topic: 'Python · 基础',
        points: [
          'list / tuple / dict / set 的实现与复杂度',
          '可变默认参数的坑',
          '浅拷贝与深拷贝',
          '推导式、生成器与惰性求值',
          '装饰器的本质与 functools.wraps',
          '上下文管理器与 with',
          '异常体系与 else / finally',
        ],
        reading: [
          { site: '廖雪峰', title: 'Python 教程', url: `${LXF}/books/python/index.html` },
          { site: 'Python 官方', title: 'Python 教程（中文）', url: 'https://docs.python.org/zh-cn/3/tutorial/index.html' },
        ],
        exercises: [
          {
            id: 'py-basics-1',
            task: '写一个带超时和重试的装饰器，支持同步函数，保留原函数的签名与文档。',
            checks: [
              '不 wraps 会丢掉什么，为什么在生产里这件事有影响',
              '重试之间的退避你怎么算的',
              '哪些异常不该重试',
            ],
            difficulty: 'medium',
          },
        ],
      },
      {
        id: 'py-oop',
        title: '对象模型',
        topic: 'Python · 对象模型',
        points: [
          '一切皆对象：type 与 object 的关系',
          'MRO 与多重继承',
          '__slots__、__getattr__、__getattribute__ 的差别',
          '描述符与 property',
          '魔术方法：__eq__ / __hash__ 的配对约束',
          'dataclass 与 pydantic 各解决什么',
        ],
        reading: [
          { site: 'Python 官方', title: '数据模型', url: 'https://docs.python.org/zh-cn/3/reference/datamodel.html' },
        ],
        exercises: [
          {
            id: 'py-oop-1',
            task: '用描述符实现一个带类型校验和范围校验的字段，并说明它和 property 的取舍。',
            checks: [
              '数据描述符和非数据描述符的查找优先级',
              '为什么校验逻辑放在描述符里比放在 __init__ 里更好复用',
              'pydantic 大致是怎么做同一件事的',
            ],
            difficulty: 'hard',
          },
        ],
      },
      {
        id: 'py-concurrency',
        title: '并发与异步',
        topic: 'Python · 并发',
        points: [
          'GIL 是什么，它到底限制了什么',
          '多线程 / 多进程 / 协程分别适合哪种任务',
          'asyncio 的事件循环与 await 的含义',
          '阻塞调用混进 async 代码会发生什么',
          'concurrent.futures 的两种 Executor',
          '进程间通信与共享内存',
        ],
        reading: [
          { site: 'Python 官方', title: 'asyncio', url: 'https://docs.python.org/zh-cn/3/library/asyncio.html' },
        ],
        exercises: [
          {
            id: 'py-conc-1',
            task: '同一个批量 HTTP 请求任务，用线程池和 asyncio 各写一版，压测对比并解释差距。',
            checks: [
              'IO 密集为什么多线程也能快，GIL 不是锁住了吗',
              'asyncio 版本里如果混进一个同步的 requests 调用会怎样',
              '并发数你是怎么限制的',
            ],
            difficulty: 'medium',
          },
        ],
      },
      {
        id: 'py-engineering',
        title: '工程化',
        topic: 'Python · 工程',
        points: [
          '虚拟环境与依赖锁（pip / poetry / uv）',
          '类型注解与 mypy',
          'pytest：fixture、参数化、mock',
          '打包与发布',
          '日志与配置管理',
        ],
        reading: [
          { site: 'Python 官方', title: 'typing', url: 'https://docs.python.org/zh-cn/3/library/typing.html' },
        ],
        exercises: [
          {
            id: 'py-eng-1',
            task: '给一个没有类型注解、没有测试的小脚本补上注解、mypy 通过、pytest 覆盖主要分支。',
            checks: [
              '哪些地方的注解最值钱（提示：边界）',
              '你 mock 了什么，为什么不 mock 更多',
              'mypy 报的哪一条让你发现了真实 bug',
            ],
            difficulty: 'easy',
          },
        ],
      },
    ],
  },

  {
    id: 'mysql',
    label: 'MySQL / 数据库',
    stackTerms: ['mysql', 'postgresql', 'oracle', 'tidb', 'oceanbase'],
    note: '几乎所有后端岗都问，而且是能问到很深的一块。索引和事务是核心。',
    stages: [
      {
        id: 'db-sql',
        title: 'SQL 与执行计划',
        topic: 'MySQL · SQL 与执行计划',
        points: [
          'join 的几种类型与驱动表选择',
          'group by / having / 窗口函数',
          'explain 各列怎么读（type、key、rows、Extra）',
          '一条查询从连接到返回经历了什么',
          '慢查询日志与定位流程',
        ],
        reading: [
          { site: '廖雪峰', title: 'SQL 教程', url: `${LXF}/books/sql/index.html` },
          { site: '卡码笔记', title: '数据库基础（SQL 执行流程）', url: `${KAMA}/base/` },
        ],
        exercises: [
          {
            id: 'db-sql-1',
            task: '造一张百万行的表，写一条慢查询，用 explain 找出原因并优化到毫秒级。',
            checks: [
              'explain 里哪一列最先告诉你「走了全表」',
              '你加的索引为什么是这个顺序',
              '优化之后 rows 估算变了多少，实际耗时变了多少',
            ],
            difficulty: 'medium',
          },
        ],
      },
      {
        id: 'db-index',
        title: '索引',
        topic: 'MySQL · 索引',
        points: [
          'B+ 树为什么适合做磁盘索引（对比 B 树、哈希、跳表）',
          '聚簇索引与二级索引，回表是什么',
          '联合索引与最左前缀',
          '覆盖索引与索引下推',
          '索引失效的常见写法',
          '什么时候不该加索引',
        ],
        reading: [
          { site: 'JavaGuide', title: 'MySQL 常见面试题', url: `${JG}/database/mysql/mysql-questions-01.html` },
          { site: '卡码笔记', title: 'MySQL 索引（B+ 树）', url: `${KAMA}/base/` },
        ],
        exercises: [
          {
            id: 'db-idx-1',
            task: '针对同一组查询设计联合索引，验证「最左前缀」和「覆盖索引」两种效果，用 explain 给出证据。',
            checks: [
              '为什么把区分度高的列放前面不总是对的',
              'Extra 里的 Using index 和 Using index condition 分别意味着什么',
              '这张表再加一个索引的代价是什么',
            ],
            difficulty: 'medium',
          },
        ],
      },
      {
        id: 'db-txn',
        title: '事务与锁',
        topic: 'MySQL · 事务与锁',
        points: [
          'ACID 与四种隔离级别各解决什么问题',
          'MVCC 的实现：undo log、read view、可见性判断',
          '快照读与当前读',
          '行锁、间隙锁、next-key lock',
          '死锁的形成与排查',
          '为什么 RR 下还会有幻读的争议',
        ],
        reading: [
          { site: '卡码笔记', title: 'MVCC 机制', url: `${KAMA}/base/` },
          { site: 'JavaGuide', title: 'MySQL 事务与锁', url: `${JG}/database/mysql/mysql-questions-01.html` },
        ],
        exercises: [
          {
            id: 'db-txn-1',
            task: '开两个 session 复现一次死锁，用 show engine innodb status 读出死锁日志并解释。',
            checks: [
              '两个事务各自持有什么、等待什么',
              '为什么加索引能减少这类死锁',
              '你会怎么改业务代码来避免它',
            ],
            difficulty: 'hard',
          },
        ],
      },
      {
        id: 'db-ha',
        title: '日志、高可用与扩展',
        topic: 'MySQL · 日志与高可用',
        points: [
          'redo log / undo log / binlog 各自的作用与写入时机',
          '两阶段提交为什么是必要的',
          '主从复制的三种模式与延迟成因',
          '分库分表的触发条件与代价',
          '常见的迁移与扩容方案',
        ],
        reading: [
          { site: '卡码笔记', title: 'MySQL 日志文件', url: `${KAMA}/base/` },
          { site: 'MySQL 官方', title: 'Reference Manual', url: 'https://dev.mysql.com/doc/refman/8.0/en/' },
        ],
        exercises: [
          {
            id: 'db-ha-1',
            task: '本地起一主一从，制造主从延迟，并写一段「读写分离下读到旧数据」的复现代码。',
            checks: [
              '延迟是怎么产生的，从哪看',
              '业务上有哪几种办法绕开读旧数据',
              '强制走主库的代价是什么',
            ],
            difficulty: 'hard',
          },
        ],
      },
    ],
  },

  {
    id: 'redis',
    label: 'Redis',
    stackTerms: ['redis', 'memcached'],
    note: '问得频繁但深度有限，性价比高。缓存三件套和分布式锁是必问。',
    stages: [
      {
        id: 'redis-ds',
        title: '数据结构与命令',
        topic: 'Redis · 数据结构',
        points: [
          '五种基本类型与各自的底层编码',
          'ziplist / listpack / skiplist 的取舍',
          'bitmap / hyperloglog / geo 的典型用法',
          '单线程模型为什么还这么快',
          '大 key、热 key 的危害与处理',
        ],
        reading: [
          { site: 'JavaGuide', title: 'Redis 常见面试题', url: `${JG}/database/redis/redis-questions-01.html` },
          { site: 'Redis 官方', title: 'Redis Docs', url: 'https://redis.io/docs/latest/' },
        ],
        exercises: [
          {
            id: 'redis-ds-1',
            task: '用 zset 实现一个排行榜，支持同分按时间先后排序，并写出分页查询。',
            checks: [
              '同分排序你是怎么编码进 score 的，精度够不够',
              'zrevrange 分页在数据变动时会漏数据吗',
              '这个榜有一百万人时内存大概多少',
            ],
            difficulty: 'medium',
          },
        ],
      },
      {
        id: 'redis-persist',
        title: '持久化与内存',
        topic: 'Redis · 持久化与内存',
        points: [
          'RDB 与 AOF 的差别、混合持久化',
          'fork 与 copy-on-write 带来的内存尖峰',
          '过期删除：惰性 + 定期',
          '八种内存淘汰策略怎么选',
          'maxmemory 配多少合适',
        ],
        reading: [
          { site: '卡码笔记', title: 'Redis 持久化（RDB / AOF）', url: `${KAMA}/base/` },
          { site: 'Redis 官方', title: 'Persistence', url: 'https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/' },
        ],
        exercises: [
          {
            id: 'redis-per-1',
            task: '写一个脚本灌入足够数据触发内存淘汰，观察不同 maxmemory-policy 下哪些 key 先没。',
            checks: [
              'allkeys-lru 和 volatile-lru 的差别在什么场景下致命',
              'Redis 的 LRU 是近似的，近似在哪',
              '如果所有 key 都没有 TTL，volatile-* 会发生什么',
            ],
            difficulty: 'medium',
          },
        ],
      },
      {
        id: 'redis-cache',
        title: '缓存问题与分布式锁',
        topic: 'Redis · 缓存与锁',
        points: [
          '缓存穿透 / 击穿 / 雪崩的区别与各自解法',
          '缓存与数据库的一致性：先删还是后删、延迟双删',
          'SETNX + 过期时间做锁的三个坑',
          'Redlock 的争议',
          '主从 / 哨兵 / Cluster 的选型',
        ],
        reading: [
          { site: 'JavaGuide', title: 'Redis 缓存与分布式锁', url: `${JG}/database/redis/redis-questions-01.html` },
        ],
        exercises: [
          {
            id: 'redis-lock-1',
            task: '实现一个分布式锁：带唯一 value、Lua 脚本原子释放、可续期（看门狗），并写测试证明「不会释放别人的锁」。',
            checks: [
              '为什么释放必须用 Lua 而不能先 get 再 del',
              '续期线程挂了会怎样，锁超时时间该怎么定',
              '主从切换时这把锁可能失效，你怎么权衡',
            ],
            difficulty: 'hard',
          },
        ],
      },
    ],
  },

  {
    id: 'ts',
    label: 'TypeScript',
    stackTerms: ['typescript', 'ts', 'javascript', 'js', 'node', 'nodejs'],
    note: '前端和 Node 后端都问。类型系统那一段是分水岭：会用和会设计类型是两回事。',
    stages: [
      {
        id: 'ts-types',
        title: '类型系统：从会用到会设计',
        topic: 'TypeScript · 类型',
        points: [
          '结构化类型（duck typing）：为什么两个不相关的接口可以互相赋值',
          'interface 和 type 的真实差别：声明合并、以及能不能表达联合类型',
          '联合类型与交叉类型，以及为什么 A | B 上只能访问公共成员',
          '类型收窄：typeof / instanceof / in / 字面量判别联合',
          '泛型约束 extends，以及 keyof / typeof / 索引访问类型',
          'unknown、any、never 三者的定位：哪个是顶类型、哪个是底类型',
          '型变：函数参数为什么默认是双变的，strictFunctionTypes 改了什么',
        ],
        reading: [
          { site: 'TypeScript 官方', title: 'Handbook', url: 'https://www.typescriptlang.org/docs/handbook/intro.html' },
          { site: 'TypeScript 官方', title: 'Type Manipulation', url: 'https://www.typescriptlang.org/docs/handbook/2/types-from-types.html' },
        ],
        exercises: [
          {
            id: 'ts-types-1',
            task: '写一个 `DeepReadonly<T>`，递归地把对象每一层都变成只读，并且数组也要处理。',
            checks: [
              '为什么要用映射类型加条件类型，而不是直接 Readonly<T>',
              '碰到函数类型和 Date 这种内置对象时会发生什么',
              '递归类型什么时候会触发「类型实例化过深」，怎么绕开',
            ],
            difficulty: 'medium',
          },
          {
            id: 'ts-types-2',
            task: '给一个只接受对象已有 key 的 `get(obj, key)`，返回值类型要精确到那个 key 对应的类型。',
            checks: [
              'keyof 和索引访问类型在这里各自起什么作用',
              '传一个不存在的 key 时报错发生在编译期还是运行期',
              '如果要支持 "a.b.c" 这种路径，类型上要怎么拆',
            ],
            difficulty: 'medium',
          },
        ],
      },
      {
        id: 'ts-runtime',
        title: '类型擦除之后：运行时还剩什么',
        topic: 'TypeScript · 运行时',
        points: [
          '类型在编译后全部消失，所以运行时拿不到类型信息',
          '为什么需要运行时校验（zod 这类），以及它和静态类型的分工',
          '类型断言 as 与类型守卫的区别：一个是「相信我」，一个是真的检查了',
          'declare 和 .d.ts：怎么给一个没有类型的 JS 库补类型',
          'strict 系列开关各自关掉了什么检查',
        ],
        reading: [
          { site: 'TypeScript 官方', title: 'Narrowing', url: 'https://www.typescriptlang.org/docs/handbook/2/narrowing.html' },
          { site: 'TypeScript 官方', title: 'tsconfig 参考', url: 'https://www.typescriptlang.org/tsconfig' },
        ],
        exercises: [
          {
            id: 'ts-runtime-1',
            task: '给一个来自网络的 JSON 写一个类型守卫函数 `isUser(x: unknown): x is User`，并说明它和 `as User` 的差别。',
            checks: [
              '`as User` 在运行时做了什么（答案是：什么都没做）',
              '守卫函数返回 false 时，调用方那一侧的类型变成什么',
              '为什么线上接口改了字段，纯 TS 类型救不了你',
            ],
            difficulty: 'easy',
          },
        ],
      },
      {
        id: 'ts-async',
        title: '异步与事件循环',
        topic: 'TypeScript · 异步',
        points: [
          '事件循环：宏任务与微任务的执行顺序',
          'Promise 的三种状态与链式调用中的错误传播',
          'async/await 本质上是什么（以及它不会让同步函数变异步）',
          'Promise.all / allSettled / race / any 各自的短路行为',
          '未捕获的 rejection 会怎样，以及为什么它在界面上表现为「卡住」',
          'AbortController 与取消：为什么 Promise 本身不可取消',
        ],
        reading: [
          { site: 'MDN', title: '事件循环', url: 'https://developer.mozilla.org/zh-CN/docs/Web/JavaScript/Event_loop' },
          { site: 'MDN', title: 'Promise', url: 'https://developer.mozilla.org/zh-CN/docs/Web/JavaScript/Reference/Global_Objects/Promise' },
        ],
        exercises: [
          {
            id: 'ts-async-1',
            task: '写一个带超时和取消的 `fetchWithTimeout`，超时后真的中止请求而不只是不再等待。',
            checks: [
              '只用 Promise.race 为什么不算「取消」',
              'AbortController 传给 fetch 之后，被中止的那个 Promise 是 reject 还是 resolve',
              '如果调用方已经 await 了，取消之后它那一行会发生什么',
            ],
            difficulty: 'medium',
          },
          {
            id: 'ts-async-2',
            task: '写一个并发上限为 N 的任务池：给一批异步任务，同时最多跑 N 个，全部完成后返回结果，顺序和输入一致。',
            checks: [
              '为什么 Promise.all 不能限制并发',
              '其中一个任务抛错时，剩下的应该继续还是全停，你怎么选',
              '返回值顺序和完成顺序不一致，你是怎么保证的',
            ],
            difficulty: 'hard',
          },
        ],
      },
    ],
  },
];

/**
 * 按你勾的技术栈排序：勾过的排前面。
 *
 * 不隐藏没勾的。 「我该不该学 Go」本身常常就是你打开这一页的原因，
 * 按勾选过滤掉会让这一页永远只能确认你已经知道的事。
 */
/**
 * 内置路线 + 你自己导进来的。
 *
 * 自己的排在内置前面：你专门导进来的东西，不该还要往下翻。
 * 同 id 时以自己的为准 —— 那是覆盖内置路线的唯一办法。
 */
export function allTracks(): Track[] {
  const custom = customTracks();
  const ids = new Set(custom.map((t) => t.id));
  return [...custom, ...TRACKS.filter((t) => !ids.has(t.id))];
}

export function tracksFor(stack: string[]): Track[] {
  const mine = new Set(stack.map((s) => s.toLowerCase()));
  const score = (t: Track): number => (t.stackTerms.some((x) => mine.has(x)) ? 0 : 1);
  return allTracks().sort((a, b) => score(a) - score(b));
}

export function findTrack(id: string): Track | undefined {
  return allTracks().find((t) => t.id === id);
}

export function findStage(trackId: string, stageId: string): { track: Track; stage: TrackStage } {
  const track = findTrack(trackId);
  if (!track) throw new Error(`没有这条路线：${trackId}`);
  const stage = track.stages.find((s) => s.id === stageId);
  if (!stage) throw new Error(`路线 ${trackId} 里没有这一段：${stageId}`);
  return { track, stage };
}

// ── 进度 ──────────────────────────────────────────────────────────────

export interface StageProgress {
  stageId: string;
  title: string;
  topic: string;
  points: number;
  exercises: number;
  /** 题库里落在这一段的题数（知识点 + 代码练习） */
  inLibrary: number;
  /** 其中的代码练习 */
  coding: number;
  due: number;
  /** 上次没答上来的 */
  weak: number;
  /** 已经加进题库的练习 id —— 界面据此把按钮变成「已加入」 */
  addedExercises: string[];
}

export interface TrackProgress {
  trackId: string;
  label: string;
  note: string;
  /** 是不是你勾过的技术栈 */
  mine: boolean;
  stages: StageProgress[];
  inLibrary: number;
  due: number;
}

/**
 * 一条路线的进度。
 *
 * 口径和练习页一致：「这一段你一道题都没有」才是最有信息量的数字，
 * 所以 `inLibrary=0` 要显示出来，而不是把空的段折叠掉。
 */
export function trackProgress(db: Db, trackId: string, stack: string[] = [], now = new Date()): TrackProgress {
  const track = findTrack(trackId);
  if (!track) throw new Error(`没有这条路线：${trackId}`);
  const iso = now.toISOString();
  const rows = db
    .prepare(
      `SELECT q.id, q.topic, q.kind, q.source_ref, r.next_review_at, r.last_grade
         FROM questions q JOIN reviews r ON r.question_id = q.id`,
    )
    .all() as { id: string; topic: string | null; kind: string; source_ref: string; next_review_at: string; last_grade: number | null }[];

  const stages = track.stages.map((s) => {
    const mine = rows.filter((r) => r.topic === s.topic || r.source_ref.startsWith(`track:${track.id}/${s.id}`));
    const added = new Set(
      mine
        .map((r) => /#(.+)$/.exec(r.source_ref)?.[1])
        .filter((x): x is string => Boolean(x)),
    );
    return {
      stageId: s.id,
      title: s.title,
      topic: s.topic,
      points: s.points.length,
      exercises: s.exercises.length,
      inLibrary: mine.length,
      coding: mine.filter((r) => r.kind === 'coding').length,
      due: mine.filter((r) => r.next_review_at <= iso).length,
      weak: mine.filter((r) => r.last_grade !== null && r.last_grade < 3).length,
      addedExercises: s.exercises.filter((e) => added.has(e.id)).map((e) => e.id),
    };
  });

  const has = new Set(stack.map((x) => x.toLowerCase()));
  return {
    trackId: track.id,
    label: track.label,
    note: track.note,
    mine: track.stackTerms.some((x) => has.has(x)),
    stages,
    inLibrary: stages.reduce((n, s) => n + s.inLibrary, 0),
    due: stages.reduce((n, s) => n + s.due, 0),
  };
}

// ── 加进题库 ──────────────────────────────────────────────────────────

/**
 * 把一条代码练习加进题库。
 *
 * `kind='coding'`、`source_ref='track:<track>/<stage>#<exercise>'` ——
 * 入库之后它和一道真实面经题在库里必须分得清：
 * 前者是我出的练习，后者是有人真的拿它筛过你，复习优先级不一样。
 *
 * checks 写进 `answer_standard`：练习的目的不是「写出来」，
 * 是写完之后能答上这几个追问。没有它，这道练习做完就散了。
 */
export function addExerciseToLibrary(db: Db, trackId: string, stageId: string, exerciseId: string): AddQuestionResult {
  const { track, stage } = findStage(trackId, stageId);
  const ex = stage.exercises.find((e) => e.id === exerciseId);
  if (!ex) throw new Error(`这一段里没有练习 ${exerciseId}`);
  return addQuestion(db, {
    content: ex.task,
    topic: stage.topic,
    kind: 'coding',
    difficulty: ex.difficulty,
    sourceType: 'manual',
    sourceRef: `track:${track.id}/${stage.id}#${ex.id}`,
    credibility: 'unverified',
    answerStandard: `做完要能答上来：\n${ex.checks.map((c) => `· ${c}`).join('\n')}`,
  });
}

/**
 * 把一个知识点加进题库当八股题。
 *
 * 它不是面经原题，是提纲条目。 所以 `credibility='unverified'`、
 * `source_ref` 指回路线 —— 你以后看到它时要知道这是我列的考点，
 * 不是某家公司真的问过的话。
 */
export function addPointToLibrary(db: Db, trackId: string, stageId: string, pointIndex: number): AddQuestionResult {
  const { track, stage } = findStage(trackId, stageId);
  const point = stage.points[pointIndex];
  if (!point) throw new Error(`这一段里没有第 ${pointIndex} 个知识点`);
  return addQuestion(db, {
    content: point,
    topic: stage.topic,
    kind: 'concept',
    sourceType: 'manual',
    sourceRef: `track:${track.id}/${stage.id}#p${pointIndex}`,
    credibility: 'unverified',
  });
}

// ── 给界面的合并视图 ──────────────────────────────────────────────────

export interface TrackView {
  id: string;
  label: string;
  note: string;
  mine: boolean;
  /** 自定义路线（从你的 md 设计出来的），内置的删不掉 */
  custom: boolean;
  inLibrary: number;
  due: number;
  stages: (Omit<StageProgress, 'points'> & {
    pointList: string[];
    reading: ReadingRef[];
    exerciseList: TrackExercise[];
    points: number;
  })[];
}

/**
 * 路线 + 进度，一次给全。
 *
 * 数据量很小（五条路线、二十来段），分两次调用只会让界面出现
 * 「先画出骨架再填进度」的闪动。
 */
export function trackBoard(db: Db, stack: string[] = [], now = new Date()): TrackView[] {
  const customIds = new Set(customTracks().map((t) => t.id));
  return tracksFor(stack).map((t) => {
    const p = trackProgress(db, t.id, stack, now);
    return {
      id: t.id,
      label: t.label,
      note: t.note,
      mine: p.mine,
      custom: customIds.has(t.id),
      inLibrary: p.inLibrary,
      due: p.due,
      stages: t.stages.map((s, i) => ({
        ...p.stages[i]!,
        pointList: s.points,
        reading: s.reading,
        exerciseList: s.exercises,
      })),
    };
  });
}
