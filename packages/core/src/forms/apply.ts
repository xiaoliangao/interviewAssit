import type { BrowserBridge } from '../collectors/bridge/types.js';
import type { FormPlan, PlannedField } from './plan.js';

/**
 * 执行一份已经被人看过的填表计划。
 *
 * 这个函数里没有提交。不是「默认不提交」，是根本没有那条代码路径 ——
 * 一旦允许自动提交，这个工具的性质就变了（DESIGN §7.2 红线一）。
 */

/**
 * 叙事字段必须先展示、人确认后才写进输入框 —— 改写出来的句子会代表你说话，而你要为它负责。
 * 这句报错会原样上屏，所以只说哪几格还空着
 */
export class NarrativeNotApproved extends Error {
  constructor(refs: string[]) {
    super(`无法填写：${refs.map((r) => `「${r}」`).join('、')}还没有确认的文字。`);
    this.name = 'NarrativeNotApproved';
  }
}

/** 页面脚本的报错里带着 @e12 这种编号，是给开发者看的；这句会上屏，换成人看得懂的 */
function reason(msg: string): string {
  const first = msg.split('\n')[0] ?? '';
  if (/找不到/.test(first)) return '页面已变化，未能填入';
  if (/只读/.test(first)) return '该项为只读，请在页面上填写';
  const opt = /没有「(.+?)」这个选项/.exec(first);
  if (opt) return `选项中没有「${opt[1]}」，请在页面上选择`;
  if (/读回|没收下/.test(first)) return '页面没有收下填入的内容';
  return first.replace(/@[ek]\d+\s*/g, '').trim() || '未能填入';
}

export interface FormFillInput {
  tabId: string;
  plan: FormPlan;
  /**
   * 人已经确认过的叙事文本：ref → 最终文本。
   * 计划里 action=rewrite 的字段，必须在这里有值才会被写入。
   */
  approvedNarratives?: Record<string, string>;
  /** 只填这几个 ref。人在 UI 上取消勾选的不填 */
  only?: string[];
}

export interface FormFillResult {
  filled: { ref: string; label: string; profileKey: string | null; value: string }[];
  uploaded: { ref: string; path: string }[];
  /** 留给人填的 —— 这些要在 UI 上高亮 */
  leftToUser: { ref: string; label: string; why: string }[];
  /**
   * 写了但页面没收下的（读回值对不上、框变成只读、下拉框没这个选项）。
   * 一格失败不停下整张表：前面那几格已经交给网站了，快照必须照实记下已经填进去的那些
   */
  failed: { ref: string; label: string; error: string }[];
  /** 供投递快照使用（DESIGN §7.1 第四份） */
  snapshot: Record<string, string>;
  submitted: false;
}

export async function applyPlan(bridge: BrowserBridge, input: FormFillInput): Promise<FormFillResult> {
  const { plan } = input;
  const want = (f: PlannedField): boolean => !input.only || input.only.includes(f.ref);

  const pending = plan.fields.filter(
    (f) => f.action === 'rewrite' && want(f) && !input.approvedNarratives?.[f.ref],
  );
  if (pending.length > 0) throw new NarrativeNotApproved(pending.map((f) => f.label || f.ref));

  const filled: FormFillResult['filled'] = [];
  const uploaded: FormFillResult['uploaded'] = [];
  const leftToUser: FormFillResult['leftToUser'] = [];
  const failed: FormFillResult['failed'] = [];
  const snapshot: Record<string, string> = {};
  // 一张表里常有两格同名（两段经历的「公司名称」）：后一格不该把前一格的记录盖掉
  const keep = (f: PlannedField, v: string): void => {
    const base = f.label || f.ref;
    let k = base;
    for (let i = 2; k in snapshot; i++) k = `${base} (${i})`;
    snapshot[k] = v;
  };
  const tried = async (f: PlannedField, run: () => Promise<void>): Promise<boolean> => {
    try {
      await run();
      return true;
    } catch (e) {
      failed.push({ ref: f.ref, label: f.label, error: reason((e as Error).message) });
      return false;
    }
  };

  for (const f of plan.fields) {
    if (!want(f)) continue;
    switch (f.action) {
      case 'copy': {
        if (f.value === null) break;
        const v = f.value;
        if (!(await tried(f, () => bridge.fill(input.tabId, f.ref, v)))) break;
        filled.push({ ref: f.ref, label: f.label, profileKey: f.profileKey, value: v });
        keep(f, v);
        break;
      }
      case 'rewrite': {
        const text = input.approvedNarratives![f.ref]!;
        if (!(await tried(f, () => bridge.fill(input.tabId, f.ref, text)))) break;
        filled.push({ ref: f.ref, label: f.label, profileKey: null, value: text });
        keep(f, text);
        break;
      }
      case 'upload': {
        if (!f.value) break;
        const file = f.value;
        if (!(await tried(f, () => bridge.uploadFile(input.tabId, f.ref, file)))) break;
        uploaded.push({ ref: f.ref, path: file });
        keep(f, `(文件) ${file.split('/').pop()}`);
        break;
      }
      case 'ask_user':
        leftToUser.push({
          ref: f.ref,
          label: f.label,
          why: f.note ?? (f.fieldClass === 'decision' ? '需要你自己决定' : '个人资料中没有这一项'),
        });
        break;
      case 'skip':
        leftToUser.push({ ref: f.ref, label: f.label, why: f.note ?? '无法识别这一项' });
        break;
    }
  }

  return { filled, uploaded, leftToUser, failed, snapshot, submitted: false };
}
