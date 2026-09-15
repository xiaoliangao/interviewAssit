import fs from 'node:fs';
import path from 'node:path';
import { complete, type CompleteOptions } from '../models/complete.js';
import { ensureDir, paths } from '../util/paths.js';
import { writeFileAtomic } from '../util/atomic.js';
import type { ReadingRef, Track, TrackExercise, TrackStage } from './tracks.js';

/**
 * 把一份 Markdown 资料设计成一条学习路线（用户提的「agent 设计学习路线」）。
 *
 * ## 为什么这件事该交给模型，而导入题库不该
 *
 * 导入题库是搬运：你笔记里的条目就是题，结构已经把答案写明白了。
 * 设计路线是判断：同一份 Redis 笔记，「该按什么顺序学、哪一段是分水岭、
 * 学完这段该能答出什么追问」没有写在文件里，要有人读完之后想。
 *
 * ## 模型能定什么、不能定什么
 *
 * 能定：分几段、每段叫什么、每段该搞明白哪些点、练什么、练完该能答出什么追问。
 *
 * 不能定：**链接**。`reading` 只能从你这份文件里已经出现过的 URL 里挑 ——
 * 模型编一个看起来很像的文档地址是这类任务最常见也最难发现的错误
 * （地址能打开、内容却是另一回事，或者干脆 404）。文件里一个链接都没有时
 * `reading` 就是空的，这比给你一个编的强。
 *
 * ## 产出是一份可以直接改的文件
 *
 * 落在 `data/tracks/<id>.json`。和内置路线同一个形状，所以界面不用分两套。
 * 路线一定会过时，而它只是数据 —— 你随时能打开那个文件改一行，
 * 不需要等我改代码。
 */

export class BadTrackSource extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'BadTrackSource';
  }
}

const MAX_BYTES = 2 * 1024 * 1024;
/** 发给模型的正文上限。一份几万字的书塞进去只会让它抓不住重点 */
const MAX_PROMPT_CHARS = 24000;

const SYSTEM = `你在把一份技术资料整理成一条「学习路线」。

路线不是目录，也不是知识点罗列。它回答的是：这门技术该按什么顺序学，
每一段学完之后，面试里该能答出什么追问。

规则：
1. 分 3 到 5 段，从基础到深入。段与段之间要有顺序上的理由。
2. 每段给 4 到 8 个「要搞明白的事」，用陈述句，不要写成问句。
3. 每段给 1 到 2 个练习。练习是「写出一个什么东西」，不是「阅读某一章」。
4. 每个练习配 2 到 3 个追问 —— 做完之后该能答上来的问题。这才是练习的目的。
5. 只用给定资料里出现过的内容。不要引入资料里没有的技术、库、或者概念。
6. 不要写任何链接。链接由程序从原文里取。

按这个格式输出，没有别的内容：
STAGE | <这一段叫什么> | <这一段的主题标签>
POINT | <要搞明白的事>
POINT | <要搞明白的事>
EX | <练习任务> | easy|medium|hard
CHECK | <做完该能答上来的追问>
CHECK | <做完该能答上来的追问>
STAGE | <下一段…>`;

/** 从 markdown 里把所有 URL 抠出来，连同它前面那段文字当标题 */
function readingsIn(md: string): ReadingRef[] {
  const out: ReadingRef[] = [];
  const seen = new Set<string>();
  // [标题](url) 优先：标题是作者自己写的
  for (const m of md.matchAll(/\[([^\]]{1,80})\]\((https?:\/\/[^\s)]+)\)/g)) {
    const url = m[2]!;
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ site: new URL(url).hostname.replace(/^www\./, ''), title: m[1]!.trim(), url });
  }
  // 裸链接兜底
  for (const m of md.matchAll(/(?<!\()\bhttps?:\/\/[^\s)<>"']+/g)) {
    const url = m[0];
    if (seen.has(url)) continue;
    seen.add(url);
    const host = new URL(url).hostname.replace(/^www\./, '');
    out.push({ site: host, title: host, url });
  }
  return out;
}

interface Parsed {
  stages: { title: string; topic: string; points: string[]; exercises: TrackExercise[] }[];
  dropped: { reason: string; text: string }[];
}

function parseDesign(text: string, trackId: string): Parsed {
  const stages: Parsed['stages'] = [];
  const dropped: Parsed['dropped'] = [];
  let ex: TrackExercise | null = null;

  const flushEx = (): void => {
    if (!ex) return;
    const stage = stages[stages.length - 1];
    // 没有追问的练习不收：练习的目的就是那几个追问
    if (stage && ex.checks.length > 0) stage.exercises.push(ex);
    else if (ex.checks.length === 0) dropped.push({ reason: '练习没有追问', text: ex.task.slice(0, 60) });
    ex = null;
  };

  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;

    const st = /^STAGE\s*\|\s*([^|]+?)\s*\|\s*(.+)$/i.exec(line);
    if (st) {
      flushEx();
      stages.push({ title: st[1]!.trim(), topic: st[2]!.trim(), points: [], exercises: [] });
      continue;
    }
    const pt = /^POINT\s*\|\s*(.+)$/i.exec(line);
    if (pt) {
      flushEx();
      const cur = stages[stages.length - 1];
      if (!cur) { dropped.push({ reason: '出现在任何一段之前', text: pt[1]!.slice(0, 60) }); continue; }
      cur.points.push(pt[1]!.trim());
      continue;
    }
    const e = /^EX\s*\|\s*([^|]+?)\s*\|\s*(easy|medium|hard)\s*$/i.exec(line);
    if (e) {
      flushEx();
      if (stages.length === 0) { dropped.push({ reason: '出现在任何一段之前', text: e[1]!.slice(0, 60) }); continue; }
      ex = {
        id: `${trackId}-ex-${stages.length}-${(stages[stages.length - 1]!.exercises.length + 1)}`,
        task: e[1]!.trim(),
        checks: [],
        difficulty: e[2]!.toLowerCase() as TrackExercise['difficulty'],
      };
      continue;
    }
    const ck = /^CHECK\s*\|\s*(.+)$/i.exec(line);
    if (ck) {
      if (!ex) { dropped.push({ reason: '追问没有对应的练习', text: ck[1]!.slice(0, 60) }); continue; }
      ex.checks.push(ck[1]!.trim());
      continue;
    }
    if (line.length > 10) dropped.push({ reason: '格式认不出来', text: line.slice(0, 60) });
  }
  flushEx();

  return { stages: stages.filter((s) => s.points.length > 0), dropped };
}

export interface DesignTrackInput {
  file: string;
  /** 路线 id。只能是小写字母、数字和连字符 —— 它会变成文件名 */
  id: string;
  label: string;
  /** 对应 rubric 里勾的技术词，用来把这条路线排到前面 */
  stackTerms?: string[];
  note?: string;
  model?: CompleteOptions;
}

export interface DesignTrackResult {
  track: Track;
  file: string;
  provider: string;
  /** 从原文里找到多少个链接，以及分给了各段多少 */
  readings: number;
  dropped: { reason: string; text: string }[];
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function customTracksDir(): string {
  return path.join(paths.data, 'tracks');
}

/** 自己导进来的路线。读不出来的单个文件跳过，不影响其余的 */
export function customTracks(): Track[] {
  const dir = customTracksDir();
  if (!fs.existsSync(dir)) return [];
  const out: Track[] = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    try {
      const t = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as Track;
      if (t && t.id && Array.isArray(t.stages)) out.push(t);
    } catch {
      // 一个坏文件不该让整个学习路线页打不开
    }
  }
  return out;
}

export function removeCustomTrack(id: string): boolean {
  const f = path.join(customTracksDir(), `${id}.json`);
  if (!fs.existsSync(f)) return false;
  fs.rmSync(f);
  return true;
}

export async function designTrackFromMarkdown(input: DesignTrackInput): Promise<DesignTrackResult> {
  if (!ID_RE.test(input.id)) {
    throw new BadTrackSource(`路线 id 只能是小写字母、数字和连字符：${input.id}`);
  }
  if (!fs.existsSync(input.file)) throw new BadTrackSource(`找不到文件：${input.file}`);
  const st = fs.statSync(input.file);
  if (st.size > MAX_BYTES) {
    throw new BadTrackSource(`${(st.size / 1024 / 1024).toFixed(1)}MB，超过 2MB 上限。`);
  }
  const md = fs.readFileSync(input.file, 'utf8');
  if (md.trim().length < 200) {
    throw new BadTrackSource('这份文件太短，设计不出一条有顺序的路线。');
  }

  const readings = readingsIn(md);
  const body = md.length > MAX_PROMPT_CHARS ? `${md.slice(0, MAX_PROMPT_CHARS)}\n…（后面截断了）` : md;

  // 资料是你本地的文件，可能是内部文档，所以按 private 走 ——
  // 路由层据此决定发不发得出去，要走云端得你自己有一个 public 档的接入点
  const r = await complete(
    {
      task: 'question_answer',
      visibility: 'private',
      system: SYSTEM,
      prompt: `技术名称：${input.label}\n\n资料正文：\n${body}`,
    },
    input.model ?? {},
  );

  const parsed = parseDesign(r.text, input.id);
  if (parsed.stages.length === 0) {
    throw new BadTrackSource(
      '模型没有产出可用的分段。换一份结构更清楚的资料再试，或者手写一份 ' +
        `${path.join(customTracksDir(), `${input.id}.json`)}（格式和内置路线一样）。`,
    );
  }

  // 链接平均分给各段：模型不许写链接，所以这里只能按位置分。
  // 宁可分得粗糙，也不让它编一个看起来很像的地址。
  const per = Math.ceil(readings.length / parsed.stages.length);
  const stages: TrackStage[] = parsed.stages.map((s, i) => ({
    id: `${input.id}-${i + 1}`,
    title: s.title,
    topic: s.topic,
    points: s.points,
    reading: readings.slice(i * per, (i + 1) * per),
    exercises: s.exercises,
  }));

  const track: Track = {
    id: input.id,
    label: input.label,
    stackTerms: input.stackTerms ?? [input.id],
    note: input.note ?? `从《${path.basename(input.file)}》设计的路线。链接取自原文，分段与练习由模型给出。`,
    stages,
  };

  ensureDir(customTracksDir());
  const out = path.join(customTracksDir(), `${input.id}.json`);
  writeFileAtomic(out, `${JSON.stringify(track, null, 2)}\n`);

  return { track, file: out, provider: r.provider, readings: readings.length, dropped: parsed.dropped };
}
