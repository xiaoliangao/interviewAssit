import { TECH_LEXICON, canonTech } from './parse.js';

/**
 * 可勾选的技术栈清单（DESIGN §6.3）。
 *
 * 为什么不让人自由输入就完事：**用户填的词和 JD 解析认的词必须是同一批**。
 * 手写「Golang」而 JD 解析把 `golang` 归一成 `go`，两边就对不上 ——
 * 屏幕上你明明填了，分数里却算没命中，而且不报错。这类沉默的错配
 * 比少一个选项难查得多，因为界面看起来完全正常。
 *
 * 所以这份清单是 {@link TECH_LEXICON} 的分组视图，不是另写一份 ——
 * `tests/stack-catalog.test.ts` 会逐项检查它是词表的子集。
 *
 * **仍然允许自己加词。** 加进来的词会经由 `extraTech` 进入 JD 解析的词表
 * （见 `parseTechStack`），所以自定义词同样能被匹配到 —— 清单是省事，不是围栏。
 */

export interface TechGroup {
  label: string;
  /** 归一后的词。勾选写回 rubric 的就是这些字面值 */
  items: string[];
}

export const TECH_CATALOG: TechGroup[] = [
  {
    label: '编程语言',
    items: ['go', 'java', 'python', 'typescript', 'javascript', 'node.js', 'rust', 'c++', 'c#',
      'php', 'ruby', 'scala', 'kotlin', 'swift'],
  },
  {
    label: '后端框架与通信',
    items: ['spring', 'spring boot', 'spring cloud', 'gin', 'echo', 'django', 'flask', 'fastapi',
      'laravel', 'rails', '.net', 'dubbo', 'grpc', 'thrift', 'graphql'],
  },
  {
    label: '前端与客户端',
    items: ['react', 'vue', 'angular', 'svelte', 'next.js', 'nuxt', 'flutter', 'react native'],
  },
  {
    label: '数据库',
    items: ['mysql', 'postgresql', 'oracle', 'sqlserver', 'mongodb', 'tidb', 'oceanbase',
      'clickhouse', 'hbase', 'cassandra', 'doris', 'starrocks', 'elasticsearch'],
  },
  {
    label: '缓存与消息',
    items: ['redis', 'memcached', 'kafka', 'rabbitmq', 'rocketmq', 'pulsar', 'nats'],
  },
  {
    label: '云原生与运维',
    items: ['kubernetes', 'docker', 'helm', 'istio', 'terraform', 'ansible', 'jenkins',
      'gitlab ci', 'argocd', 'prometheus', 'grafana', 'elk', 'skywalking', 'opentelemetry',
      'nginx', 'linux', 'shell', 'git'],
  },
  {
    label: '云平台',
    items: ['aws', 'gcp', 'azure', '阿里云', '腾讯云', '华为云'],
  },
  {
    label: '大数据',
    items: ['hadoop', 'spark', 'flink', 'hive', 'airflow', 'dbt'],
  },
  {
    label: 'AI / 模型',
    items: ['pytorch', 'tensorflow', 'langchain', 'llm', 'rag', 'transformer'],
  },
];

/** 清单里的全部词（归一后）。 */
export function catalogTerms(): string[] {
  return TECH_CATALOG.flatMap((g) => g.items);
}

/**
 * 把人填的词归一到词表的写法：`Golang` → `go`、`K8S` → `kubernetes`。
 *
 * 打分前必须过这一道。JD 那边的词早就归一过了（见 `parseTechStack`），
 * 只归一一边等于没归一。
 */
export function normalizeStack(stack: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of stack) {
    const t = canonTech(raw.trim());
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

/** 不在清单里的自定义词 —— 界面上单独一栏显示，好让人看见自己加过什么。 */
export function customTerms(stack: string[]): string[] {
  const known = new Set(catalogTerms());
  return normalizeStack(stack).filter((t) => !known.has(t));
}
