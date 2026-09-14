import { useCallback, useEffect, useState, type ReactNode } from 'react';

/**
 * 可折叠的一块。
 *
 * 事实库那一屏有 739 行，一次铺开十来个表格 —— 而你每次进去通常只改一样
 * 东西。真正的代价不是滚动：**要改的那一栏在第三屏，你得先滚过两屏
 * 跟这次无关的内容**，于是「顺手改一下」变成了一件要下决心的事。
 *
 * ## 折叠状态要记住
 *
 * 每次进来都恢复成默认展开，等于没折叠 —— 你上次收起来的那几块又挡在路上。
 * 所以状态存 localStorage，按 `id` 分。
 *
 * 它是纯粹的显示偏好，丢了没有任何后果，所以：
 *   - 不进事实库，不进数据库，不进备份
 *   - 读写都包在 try/catch 里（隐私窗口、清过站点数据时会抛）
 */

const KEY = 'assit.fold.';

function remembered(id: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(KEY + id);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}

function remember(id: string, open: boolean): void {
  try {
    localStorage.setItem(KEY + id, open ? '1' : '0');
  } catch {
    /* 存不下就算了 —— 一个显示偏好不该让操作失败 */
  }
}

const OPEN_EVENT = 'assit:fold-open';

/**
 * 从外面展开某一块，用在「跳到这个字段」这类跨组件的场景。
 * 走事件而不是层层传 prop：折叠块散在好几个面板里，为一个偶发的跳转
 * 给每一层加一个参数不值得。
 */
export function openFold(id: string): void {
  remember(id, true);
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { id } }));
}

export function Fold(props: {
  /** localStorage 的键。**改名等于把用户收起来的状态清空**，别随手改 */
  id: string;
  title: string;
  /** 标题右边那句话。收起来时它是唯一的线索，所以要写有信息量的 */
  hint?: ReactNode;
  /** 右上角的计数 / 状态角标。收起来时也看得见 */
  badge?: ReactNode;
  defaultOpen?: boolean;
  /** 跳转过来时高亮整块。用在「这一整段还没填」的场景 */
  highlight?: boolean;
  children: ReactNode;
}): JSX.Element {
  const [open, setOpen] = useState(() => remembered(props.id, props.defaultOpen ?? false));

  useEffect(() => {
    const on = (e: Event): void => {
      if ((e as CustomEvent<{ id: string }>).detail?.id === props.id) setOpen(true);
    };
    window.addEventListener(OPEN_EVENT, on);
    return () => window.removeEventListener(OPEN_EVENT, on);
  }, [props.id]);
  const toggle = useCallback(() => {
    setOpen((v) => {
      remember(props.id, !v);
      return !v;
    });
  }, [props.id]);

  return (
    <section
      id={props.id}
      className={`fold${open ? ' open' : ''}${props.highlight ? ' jump' : ''}`}
    >
      <button className="fold-head" onClick={toggle} aria-expanded={open}>
        <span className="caret">{open ? '▾' : '▸'}</span>
        <span className="fold-title">{props.title}</span>
        {props.hint && <span className="fold-hint">{props.hint}</span>}
        <span className="spacer" />
        {props.badge}
      </button>
      {/* 用 hidden 而不是条件渲染：收起来时表单里填了一半的内容要还在。
          条件渲染会把子树整个卸载，下次展开是一张空表 —— 这是个
          「收起来再展开，我刚填的没了」的 bug，而且很难让人相信是折叠导致的 */}
      <div className="fold-body" hidden={!open}>
        {props.children}
      </div>
    </section>
  );
}
