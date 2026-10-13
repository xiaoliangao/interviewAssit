/**
 * 助手能点什么、不能点什么（2026-10-04 用户：「助手为什么不点击页面？可以点击，不然怎么模拟真实请求」）。
 *
 * 点击用来**看**：点开岗位卡片、翻页、筛选、切标签页。腾讯这类站的岗位卡片没有链接，只能点开；
 * 而外壳发的是真的鼠标事件，页面收到的点击和人点的一样（`isTrusted`，能触发只允许用户手势打开的新标签页）。
 *
 * 点击**不用来做决定**：投递、沟通、打招呼、提交、登录、关注、验证一律不点 —— 这是 DESIGN §7.2 的红线一，
 * 不因为换成了点击就松（唯一的口子是自动投递，见下面的 `ClickIntent`）。这些按钮不列给模型（看不见就点不了），点之前再按落点处的字核一遍
 * （列出来之后页面可能变了，卡片里也可能压着一颗「立即投递」）。
 *
 * 判断全在这里，外壳只负责「往这个坐标点一下」—— 换平台时被替换的那一侧不需要知道哪些字不能点。
 */

/** 不点的字。只对短字（按钮、链接的字）用：一张卡片的摘要里出现「提交代码」不该让整张卡片点不了 */
const VETO_WORDS =
  /投递|投简历|申请|网申|报名|提交|下一步|完成|发送|沟通|打招呼|聊一聊|聊聊|私信|联系|一键|确认|同意|授权|承诺|声明|登录|登陆|注册|扫码|验证|滑块|拼图|人机|关注|收藏|举报|删除|分享|下载|支付|购买|充值|退出|注销|绑定|保存|上传|预约|apply|submit|send|chat|message|log\s*in|sign\s*(in|up)|register|follow|delete|confirm|upload|download/i;

/** 不点的链接：登录、投递、聊天这几类页面 */
const VETO_HREF = /login|passport|signin|signup|register|logout|\bapply\b|deliver|\/chat|\/im\/|mailto:|tel:/i;

const SHORT = 24;

export interface ClickTarget {
  tag: string;
  /** input 的 type（只有点输入框外面那一层时才有） */
  type?: string;
  text: string;
  /** 单选、勾选：字不按长短放过 */
  toggle?: boolean;
  /** 去掉里面按钮、链接的字之后剩下的；判「这个元素本身是不是投递按钮」看它 */
  own?: string;
  href?: string;
  submit?: boolean;
  /** 落点处压着的卡片里面的控件（见 CLICK_POINT_JS） */
  inner?: { tag?: string; text?: string; href?: string } | null;
  /** 在弹出的对话框里（提交之后「确认投递吗？」那一种） */
  dialog?: boolean;
}

/** 点开下拉框、日期框时能点的输入框：写字的那几种。单选、勾选、文件框、按钮不算 */
const FIELD_TYPES = new Set(['', 'text', 'search', 'tel', 'email', 'url', 'number', 'date', 'month', 'week', 'time', 'datetime-local']);

/**
 * 不能点就返回原因（给模型和人看），能点返回 null。
 * `field`：填网申时点开自绘下拉框、日期框外面那一层输入框 —— 只放行写字的框
 */
export function clickVeto(t: ClickTarget, opts: { field?: boolean } = {}): string | null {
  const fieldOk = opts.field && t.tag === 'input' && FIELD_TYPES.has((t.type ?? '').toLowerCase());
  if (['input', 'select', 'textarea', 'option'].includes(t.tag) && !fieldOk) return '表单控件不点';
  if (t.submit) return '提交表单的按钮不点';
  const text = (t.own ?? t.text ?? '').trim();
  if (t.toggle && VETO_WORDS.test(t.text ?? '')) return `「${(t.text ?? '').slice(0, 30)}」这一项不勾`;
  if (text.length <= SHORT && VETO_WORDS.test(text)) return `「${text}」这类按钮不点`;
  if (t.href && VETO_HREF.test(t.href)) return '登录、投递或聊天的链接不点';
  const inner = t.inner;
  if (inner) {
    const it = (inner.text ?? '').trim();
    if (VETO_WORDS.test(it.slice(0, SHORT))) return `落点处是「${it}」，不点`;
    if (inner.href && VETO_HREF.test(inner.href)) return '落点处是登录、投递或聊天的链接，不点';
  }
  return null;
}

export class ClickVetoed extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'ClickVetoed';
  }
}

/** 列出来之后页面重画过，那个编号上已经不是原来的东西了 */
export class ClickStale extends Error {
  constructor(ref: string) {
    super(`页面已变化，${ref} 上已不是原来的元素`);
    this.name = 'ClickStale';
  }
}

/**
 * 自动投递（2026-10-05 用户：「只要我负责登录，然后 app 负责进入界面填写信息，可以选择直接提交 / 审核提交两种形式」）
 * 要点的那几颗按钮。它们正是 `clickVeto` 拦的那一类，所以单开一条路：调用方说清楚这一下是为了什么（`intent`），
 * 落点处的字必须正好是那一类按钮的字 —— 说要点「下一步」，落点处是「提交」也不点；说要勾「同意」，落点处是别的勾选也不勾。
 *
 * 登录、验证、滑块、付款、删除无论说是为了什么都不点：登录由人来，验证遇到就停（不绕过风控）
 */
export type ClickIntent = 'entry' | 'next' | 'consent' | 'submit' | 'confirm' | 'chat' | 'send';

const INTENT_WORDS: Record<ClickIntent, RegExp> = {
  // 岗位详情页上进申请表的那一颗
  entry: /^(投递简历|投递|立即投递|我要投递|申请职位|申请该职位|申请此职位|立即申请|我要申请|申请|立即报名|报名|网申|投个简历|apply|applynow|applyforthisjob|applyforthisposition)$/i,
  // 表单里翻到下一页
  next: /^(下一步|下一页|继续|保存并继续|保存并下一步|保存，下一步|保存,下一步|保存并进入下一步|next|continue|saveandcontinue|save&continue|nextstep)$/i,
  // 勾选：只认「同意 / 已阅读 / 承诺 / 声明 / 授权」这一类，字不按长短放过
  consent: /同意|已阅读|已仔细阅读|承诺|声明|授权|知悉|agree|consent|acknowledge/i,
  // 最后那一颗
  submit: /^(提交|提交申请|提交简历|提交报名|确认提交|确认投递|确认并提交|立即投递|投递|投递简历|立即申请|完成并提交|submit|submitapplication|apply|sendapplication)$/i,
  // 提交之后弹出来问「确认投递吗」，只在对话框里
  confirm: /^(确认|确定|确认投递|确认提交|提交|投递|是|好的|ok|yes|confirm|submit)$/i,
  // BOSS 岗位页上打招呼的那一颗（2026-10-13 用户：「完善官网自动网申 + Boss」）。
  // 「继续沟通」不算：那是聊过的，点它只是进聊天页；「发送简历」「交换微信」这类聊天里的动作更不算
  chat: /^(立即沟通|立即开聊|开始沟通|打招呼|立即打招呼)$/,
  // BOSS 聊天页上发出你确认过的那句招呼语（2026-10-13 用户要「App 按岗位写一句」）。只认「发送」两个字：
  // 「发送简历」「发送附件」不是它。只在聊天页、只在写进去的字读回无误之后才点（usecases/auto-apply.ts 的 chatSend）
  send: /^发送$/,
};

const INTENT_LABEL: Record<ClickIntent, string> = {
  entry: '申请入口', next: '下一步', consent: '同意 / 承诺的勾选', submit: '提交', confirm: '确认', chat: '立即沟通', send: '发送',
};

/** 说是为了什么也不点的字 */
const NEVER = /登录|登陆|注册|扫码|验证|滑块|拼图|人机|支付|购买|充值|删除|退出|注销|解绑|取消|撤回|log\s*in|sign\s*(in|up)|register|captcha|delete|cancel|withdraw/i;

export function intentVeto(t: ClickTarget, intent: ClickIntent): string | null {
  const raw = (t.toggle ? t.text : (t.own ?? t.text)) ?? '';
  const text = raw.replace(/\s+/g, '').trim();
  if (NEVER.test(raw)) return `「${raw.slice(0, 30)}」不点`;
  if (t.href && /login|passport|signin|signup|logout/i.test(t.href)) return '登录的链接不点';
  if (intent === 'consent') {
    return t.toggle && INTENT_WORDS.consent.test(raw) ? null : `不是${INTENT_LABEL.consent}`;
  }
  if (t.toggle) return '勾选项不在这一步点';
  const type = (t.type ?? '').toLowerCase();
  if (['select', 'textarea', 'option'].includes(t.tag) || (t.tag === 'input' && !['submit', 'button'].includes(type))) return '表单控件不点';
  if (intent === 'confirm' && !t.dialog) return '不在确认对话框里';
  if (text.length > SHORT || !INTENT_WORDS[intent].test(text)) return `「${raw.slice(0, 30)}」不是${INTENT_LABEL[intent]}按钮`;
  const inner = t.inner;
  if (inner && !INTENT_WORDS[intent].test((inner.text ?? '').replace(/\s+/g, ''))) return `落点处是「${(inner.text ?? '').slice(0, 30)}」，不点`;
  return null;
}
