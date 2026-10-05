/**
 * 助手能点什么、不能点什么（2026-10-04 用户：「助手为什么不点击页面？可以点击，不然怎么模拟真实请求」）。
 *
 * 点击用来**看**：点开岗位卡片、翻页、筛选、切标签页。腾讯这类站的岗位卡片没有链接，只能点开；
 * 而外壳发的是真的鼠标事件，页面收到的点击和人点的一样（`isTrusted`，能触发只允许用户手势打开的新标签页）。
 *
 * 点击**不用来做决定**：投递、沟通、打招呼、提交、登录、关注、验证一律不点 —— 这是 DESIGN §7.2 的红线一，
 * 不因为换成了点击就松。这些按钮不列给模型（看不见就点不了），点之前再按落点处的字核一遍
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
