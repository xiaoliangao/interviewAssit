import type { Db } from '../db/index.js';
import { complete, NoProviderAvailable, PrivacyBlocked } from '../models/index.js';
import { route, type RouterOptions } from '../models/router.js';
import { addTurn } from './session.js';

/**
 * 听完你的回答再决定下一句问什么（DESIGN §8.2 / plan S3.2）。
 *
 * [mock.ts](./mock.ts) 那一层是**挑**题：题目全部来自库里已经存在的东西，
 * 模板套真实字段，不调模型 —— 因为「它为什么问我这道」必须能指回账本里的某一行。
 * 这一层不一样：**它要读你刚才说的话**，那句话库里没有，所以非调模型不可。
 *
 * 但这不意味着规矩松了，只是换了个形状：
 *
 * - 追问的依据从「账本里的某一行」变成「你刚说的某一句 + 账本里的某一行」，
 *   `basis` 仍然是必填，拿不到就丢掉这条追问（同 [probe.ts](./probe.ts) 的 parseProbes）
 * - 模型**不判断你答得好不好**。`verdict` 永远是人填的（§8.6 ②），
 *   所以这里的输出里根本没有那一栏，模型多返回了也会被丢掉
 * - 模型**不替你编经历**。系统提示里写死了「只能基于他说过的和账本里有的追问，
 *   不要假设他做过没说过的事」—— 一句「那你们当时的 QPS 峰值是多少」看着无害，
 *   但如果他从没提过 QPS，这道题就是模型自己想出来的，练它没有意义
 *
 * ## 敏感级取 turn 上存的那个，不是写死的
 *
 * `addTurn` 已经按「会话 × 主张 × 默认 private」算好了这一轮的 visibility（R11）。
 * 你的回答是自由文本，所以最低也是 `private`；挂在保密主张上就是 `nda`。
 * 这里原样把它交给路由，不做二次判断 —— 两处各算一遍迟早会算出两个不同的答案。
 *
 * 落到实处是三种情况，出路各不相同，所以错误也是分开的：
 *
 * | 这一轮 | 自己接的 API key | 本机推理服务 |
 * |---|---|---|
 * | `private`（常态，主张默认就是这一档） | **打开那个接入点的「允许处理私有内容」就能用** | 能用 |
 * | `nda`（主张标了保密） | 永远不行，**没有开关** | 能用 |
 * | 什么都没配 | `NoProviderAvailable`，界面照着说去配 | —— |
 *
 * 第二行不是实现限制：private 是你自己的东西，你有权决定它去哪；
 * nda 是你对别人的承诺，不是你一个人能免除的（§10.3）。
 */

/** 同一块最多追几轮。真实面试里一个点问到第四层的时候，问的已经不是这个点了 */
export const FOLLOWUP_LIMIT = 3;

export interface FollowUpTurn {
  id: string;
  seq: number;
  question: string;
  answer: string | null;
}

export interface FollowUpResult {
  turnId: string;
  question: string;
  basis: string;
  /** 这是这一块的第几轮追问，从 1 开始 */
  round: number;
}

export class FollowUpExhausted extends Error {
  constructor(limit: number) {
    super(`这一块已经追了 ${limit} 轮，够了。给个自评，我们看下一题。`);
    this.name = 'FollowUpExhausted';
  }
}

export class NothingToFollowUp extends Error {
  constructor(why: string) {
    super(why);
    this.name = 'NothingToFollowUp';
  }
}

interface TurnCore {
  id: string;
  session_id: string;
  seq: number;
  question: string;
  answer: string | null;
  claim_id: string | null;
  visibility: string;
  parent_turn_id: string | null;
}

function loadTurn(db: Db, turnId: string): TurnCore {
  const t = db
    .prepare(
      `SELECT id, session_id, seq, question, answer, claim_id, visibility, parent_turn_id
         FROM interview_turns WHERE id = ?`,
    )
    .get(turnId) as TurnCore | undefined;
  if (!t) throw new NothingToFollowUp('这一问不在库里了。');
  return t;
}

/**
 * 只写回答文本，**不写自评，也不走反向边**。
 *
 * 为什么要和 `recordAnswer` 分开：真实面试里你说完一段，面试官接着问，
 * 没有人在中间停下来让你给自己打分。自评是一整块聊完之后的一次判断，
 * 把它塞进每一轮会让那个判断变得廉价 —— 而它是这个系统唯一的反向边，
 * 廉价的判断会顺着它一路改到账本里去（[session.ts](./session.ts) 的 recordAnswer）。
 *
 * 所以这个函数刻意做得很窄：它只是把你说的话记下来。
 */
export function saveAnswerText(db: Db, turnId: string, answer: string): void {
  const text = answer.trim();
  if (!text) throw new NothingToFollowUp('这一轮还没有回答。');
  db.prepare(
    `UPDATE interview_turns SET answer = ?, answered_at = datetime('now') WHERE id = ?`,
  ).run(text, turnId);
}

/** 这一块的整串：根问题 + 它的全部追问，按 seq 排。复盘和出下一问都读它 */
export function turnThread(db: Db, turnId: string): FollowUpTurn[] {
  const t = loadTurn(db, turnId);
  const rootId = t.parent_turn_id ?? t.id;
  return db
    .prepare(
      `SELECT id, seq, question, answer FROM interview_turns
        WHERE id = ? OR parent_turn_id = ? ORDER BY seq`,
    )
    .all(rootId, rootId) as FollowUpTurn[];
}

const SYSTEM = `你是一位技术面试官，刚听完候选人对上一个问题的回答，现在要追问一句。

规则：
1. **只能基于他刚才说的话，和下面给出的账本字段追问。** 不要问他没提过、账本里也没有的东西 ——
   那种问题是你自己想出来的，练它没有意义。
2. 一次只问一个问题，**不超过 40 个字**，口语，因为这句话会被念出来。
3. 往「具体怎么做的」「当时为什么选这个」「边界在哪、哪些不是你做的」「这个数怎么来的」追，
   不要问八股概念题。
4. **不要评价他答得好不好**，也不要夸他。你只负责问下一句。
5. 他答得含糊、或者绕开了问题，就直接把那个含糊的地方指出来再问一遍。
6. 输出 JSON：{"question": "...", "basis": "..."}。
   basis 说明这一问是从他哪句话、或账本哪个字段来的，一句话，不超过 30 字。不要输出别的。`;

/** 单独抽出来，好在不连模型的情况下测「模型乱返回时会怎样」 */
export function parseFollowUp(text: string): { question: string; basis: string } | null {
  const raw = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const o = parsed as { question?: unknown; basis?: unknown };
  const question = typeof o.question === 'string' ? o.question.trim() : '';
  const basis = typeof o.basis === 'string' ? o.basis.trim() : '';
  // 没有 basis 的追问直接丢掉。一个指不回「你哪句话引出的」的问题，
  // 和网上抄来的八股题没有区别 —— 而那正是这整条链路要避免的
  if (!question || !basis) return null;
  return { question, basis };
}

export interface FollowUpInput {
  turnId: string;
  /** 这一轮的回答。传进来的同时会存进账本 —— 追问依据的就是它 */
  answer: string;
}

/**
 * 存下这一轮的回答，然后追问一句。
 *
 * 失败是分类的，因为「怎么办」不一样：
 * 没配本机模型 → 路由抛 `NoProviderAvailable`（原样向上抛，界面照着说去配）；
 * 追满了 → `FollowUpExhausted`（该自评了）；
 * 模型返回了但没法用 → `NothingToFollowUp`（这一块到此为止，不硬凑一句）。
 */
export async function followUp(
  db: Db,
  input: FollowUpInput,
  // RouterOptions 透传：这条链路真正容易写错的是**顺序**（先落库还是先问出来），
  // 而那只有把整条跑一遍才看得见。留这个口子是为了能拿假 provider 跑完整条
  opts: { limit?: number } & RouterOptions = {},
): Promise<FollowUpResult> {
  const turn = loadTurn(db, input.turnId);
  const answer = input.answer.trim();
  if (!answer) throw new NothingToFollowUp('这一轮还没有回答。');

  const rootId = turn.parent_turn_id ?? turn.id;
  const thread = turnThread(db, turn.id);
  const limit = opts.limit ?? FOLLOWUP_LIMIT;
  // 串里第一条是根问题，其余都是追问
  const asked = thread.length - 1;
  if (asked >= limit) throw new FollowUpExhausted(limit);

  const claim = turn.claim_id
    ? (db
        .prepare(
          `SELECT source_fact, boundary, responsibility_level, metrics
             FROM claims WHERE id = ?`,
        )
        .get(turn.claim_id) as
        | { source_fact: string; boundary: string; responsibility_level: string; metrics: string | null }
        | undefined)
    : undefined;

  const prompt = [
    claim ? `【账本里这条主张】${claim.source_fact}` : '',
    claim ? `责任等级：${claim.responsibility_level}` : '',
    claim?.boundary?.trim() ? `他自己写的边界：${claim.boundary.trim()}` : '',
    claim?.metrics?.trim() ? `指标：${claim.metrics.trim()}` : '',
    '',
    '【刚才这一轮】',
    ...thread.flatMap((t) => [
      `问：${t.question}`,
      // 最后一问的回答还没落库（见下面「先问出来再落库」），从入参取
      `答：${(t.id === turn.id ? answer : t.answer) ?? '（还没答）'}`,
    ]),
    '',
    '请追问一句。',
  ]
    .filter((l) => l !== '')
    .join('\n');

  const r = await complete(
    {
      task: 'interview_chat',
      // turn 上存的那个敏感级已经是「会话 × 主张 × 默认 private」的最高值。
      // 这里不做二次判断 —— 两处各算一遍迟早会算出两个不同的答案
      visibility: turn.visibility as never,
      system: SYSTEM,
      prompt,
      // 一句四十字的问题用不了多少 token，而这是人正等着听的一句话：
      // 上限开大只会让跑偏的模型把沉默拖长
      maxTokens: 200,
      // 追问依赖你刚说的话，而同一个问题你第二次答得往往不一样。
      // 走缓存的话「重答一遍」会拿到一模一样的追问，那不像面试，像录音回放
      noCache: true,
    },
    { db, registry: opts.registry, routes: opts.routes, availability: opts.availability },
  );

  const parsed = parseFollowUp(r.text);
  if (!parsed) {
    throw new NothingToFollowUp(
      '这一轮没追出像样的问题来。给个自评，我们看下一题 —— 硬凑一句不如不问。',
    );
  }

  // **先问出来，再落库。** 反过来写的话，模型没起来 / 返回了一堆没法用的东西时，
  // 这一轮已经带着答案变成「已答」了 —— 而界面是按「还没答的那一条」定位当前题的，
  // 于是这一块当场从眼前消失，你还没来得及给它一个自评。
  // 两步在同一个事务里：存了回答却没长出追问，和上面那种情况是一样的
  return db.transaction(() => {
    saveAnswerText(db, turn.id, answer);
    const id = addTurn(db, {
      sessionId: turn.session_id,
      question: parsed.question,
      claimId: turn.claim_id,
      questionBasis: parsed.basis,
      parentTurnId: rootId,
    });
    return { turnId: id, question: parsed.question, basis: parsed.basis, round: asked + 1 };
  })();
}

/**
 * 把本机模型先叫醒。
 *
 * 这是这条链路上**最大的一段延迟，而且最容易被漏掉**：Ollama 闲置几分钟就会把
 * 权重卸载，下一次调用要先把模型装回显存 —— 几个 G 的东西，冷启动十几秒起步。
 * 那十几秒会整整齐齐地落在「你答完第一题、等面试官开口」的那个停顿里，
 * 而之后每一轮都只要一两秒。不预热的话，你对这个功能的第一印象就是那十几秒。
 *
 * 三件事是刻意的：
 * - `noCache` —— 走缓存就不会真的把模型装起来，而那正是预热唯一的目的
 * - 吞掉全部异常 —— 没配本机模型是一种**正常状态**，不该在开场弹一个错
 * - 不等它 —— 调用方 fire-and-forget，预热本身不该让「开始」这个按钮卡住
 */
export async function warmUpInterviewModel(db: Db, opts: RouterOptions = {}): Promise<boolean> {
  try {
    // **只预热本机模型。** 接的是自己的 API key 时，这一下会变成一次真实的、
    // 要计费的调用 —— 而云端根本没有「把权重装回内存」这件事，预热一点用没有。
    // 所以先空跑一次路由看看这一步实际会打到谁身上，是本机的才发探针。
    // 用 private 去问，因为真实追问就是这个级别 —— 拿 public 问会问出另一个 provider
    const decision = await route('interview_chat', 'private', opts);
    if (decision.provider.spec.kind !== 'local') return false;
    await complete(
      {
        task: 'interview_chat',
        visibility: 'private',
        prompt: '回一个字：好',
        maxTokens: 4,
        noCache: true,
      },
      { db, ...opts },
    );
    return true;
  } catch {
    return false;
  }
}

// ── 对话模式（DESIGN §8.5.1 · 2026-10-04）────────────────────────────────

/** 对话模式里说完一轮之后，接下来怎么走 */
export interface TalkStep {
  /** 追出来的下一问。null = 这一块到此为止，按计划问下一题 */
  followUp: FollowUpResult | null;
  /**
   * 为什么不追了（followUp 不为 null 时是 null）。分类是给外壳用的：
   * `no-route` 说的是「这一场都追不了」（没配模型 / 敏感级够不着），后面几块就别再问了；
   * 其余几种只关于这一块
   */
  stopKind: 'limit' | 'closer' | 'nothing' | 'no-route' | 'failed' | null;
  /** 一句人话，界面原样显示 */
  stopReason: string | null;
}

export interface TalkInput {
  turnId: string;
  /** 这一轮的回答。已经过了外壳那道看得见的倒计时 —— 是你确认过的 */
  answer: string;
  /** 这一场每块最多追几轮。只能往下调：超过 FOLLOWUP_LIMIT 按 FOLLOWUP_LIMIT 算 */
  limit?: number;
}

/**
 * 这一轮是不是在反问那一块里。
 *
 * 出题时反问永远排在最后（mock.ts），所以「这一场最后一道计划题」就是它。
 * 只认模拟面试 —— 真实面试是你事后记的，最后一道是什么都有可能
 */
function isCloser(db: Db, sessionId: string, rootId: string): boolean {
  const r = db
    .prepare(
      `SELECT s.kind,
              (SELECT t.id FROM interview_turns t
                WHERE t.session_id = s.id AND t.parent_turn_id IS NULL
                ORDER BY t.seq DESC LIMIT 1) AS last
         FROM interview_sessions s WHERE s.id = ?`,
    )
    .get(sessionId) as { kind: string; last: string | null } | undefined;
  return r?.kind === 'mock' && r.last === rootId;
}

/**
 * 对话模式里你说完了一轮：存下这句话，能追就追一句，追不了就往下走。
 *
 * 追问本身走的还是 `followUp` —— 同一个提示词、同一个敏感级、同一个「先问出来再落库」。
 * 和打字模式只差一件事：**追不出来的时候这一轮也落库。**
 *
 * 打字模式下追不出来就不落库，是为了让这一块留在眼前等你当场自评（见 followUp）。
 * 对话模式的自评挪到了一场结束之后逐块给（§8.5.1）：这一块不会从你眼前消失，
 * 它出现在收尾那张清单上。而这句话已经过了那道倒计时，是你确认过的 ——
 * 不存的话，它会和这一块一起被下一题顶掉，收尾时你看到的是一块没有回答的题。
 *
 * 落库的只有文字：不写自评，不走反向边（`saveAnswerText`）。
 * 反向边只在收尾时你亲手给出自评的那一下走一次。
 */
export async function continueTalk(
  db: Db,
  input: TalkInput,
  opts: RouterOptions = {},
): Promise<TalkStep> {
  const turn = loadTurn(db, input.turnId);
  const answer = input.answer.trim();
  if (!answer) throw new NothingToFollowUp('这一轮还没有回答。');
  const limit = Math.max(0, Math.min(FOLLOWUP_LIMIT, Math.floor(input.limit ?? FOLLOWUP_LIMIT)));
  const rootId = turn.parent_turn_id ?? turn.id;

  const stop = (kind: NonNullable<TalkStep['stopKind']>, reason: string): TalkStep => {
    saveAnswerText(db, turn.id, answer);
    return { followUp: null, stopKind: kind, stopReason: reason };
  };

  // 反问那一题是你在问他。追问它等于让模型替公司回答「团队多大、做什么业务」——
  // 它不知道，编出来的东西练了也没用
  if (isCloser(db, turn.session_id, rootId)) return stop('closer', '反问这一题不追问。');
  // 先数再问：到了上限就不该再花一次模型调用，哪怕它会被 followUp 拦下来
  const asked = turnThread(db, turn.id).length - 1;
  if (asked >= limit) {
    return stop('limit', limit === 0 ? '这一场设成了只问计划里的题，不追问。' : `这一块追了 ${asked} 轮，够了。`);
  }
  try {
    const f = await followUp(db, { turnId: turn.id, answer }, { ...opts, limit });
    return { followUp: f, stopKind: null, stopReason: null };
  } catch (e) {
    if (e instanceof FollowUpExhausted) return stop('limit', `这一块追了 ${limit} 轮，够了。`);
    if (e instanceof NothingToFollowUp) return stop('nothing', '这一轮没追出像样的问题，按计划问下一题。');
    // 这两种说的是「这一场都追不了」，原文就是出路（去开哪个开关、配什么），原样给
    if (e instanceof PrivacyBlocked || e instanceof NoProviderAvailable) {
      return stop('no-route', e.message);
    }
    // 网络断了、接入点超时：只关于这一轮，下一块还会再试。人正对着麦克风等下一句，
    // 一个红框把整场对话卡住，不如一句「按计划往下问」
    return stop('failed', `这一轮没追成（${e instanceof Error ? e.message : String(e)}），按计划问下一题。`);
  }
}
