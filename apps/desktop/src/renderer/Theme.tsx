import { useEffect, useState } from 'react';

/**
 * 深浅主题：跟随系统 / 浅色 / 深色。
 *
 * 三态而不是两态：绝大多数时候你要的是「跟着系统走」，
 * 但偶尔会想钉死一个（投屏、白天在户外、夜里）。只给两态的开关，
 * 一旦手动切过就再也回不到跟随。
 *
 * 选择存在 localStorage：它是这台机器上这个人的显示偏好，
 * 不是事实库里的数据，不该进 data/ 也不该同步到任何地方。
 *
 * 同时告诉主进程一声（`nativeTheme.themeSource`）：窗口边框、原生
 * 滚动条、右键菜单归 Chromium 管，不通知它的话，深色界面会配一圈白边。
 */

export type ThemeChoice = 'system' | 'light' | 'dark';

const KEY = 'assit.theme';

export function readTheme(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

export function applyTheme(choice: ThemeChoice): void {
  const root = document.documentElement;
  // 跟随系统时**不写属性** —— 让 prefers-color-scheme 说了算。
  // 写一个 data-theme="system" 会让 CSS 那边多一条永远要维护的分支。
  if (choice === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', choice);
  try {
    localStorage.setItem(KEY, choice);
  } catch {
    /* 无痕窗口之类，存不下就算了，本次会话仍然生效 */
  }
  void window.assit?.setTheme?.(choice);
}

const OPTIONS: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
];

export function ThemeSwitch(): JSX.Element {
  const [choice, setChoice] = useState<ThemeChoice>(readTheme);

  useEffect(() => { applyTheme(choice); }, [choice]);

  return (
    <div className="theme-switch" role="group" aria-label="主题">
      {OPTIONS.map((o) => (
        <button
          key={o.value}
          className={choice === o.value ? 'on' : ''}
          aria-pressed={choice === o.value}
          onClick={() => setChoice(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
