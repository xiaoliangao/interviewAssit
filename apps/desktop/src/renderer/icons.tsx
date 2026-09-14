/**
 * 侧栏图标。内联 SVG，不引图标库也不用 emoji。
 *
 * emoji 在三个平台上是三种画风、三种基线，排成一列会参差不齐；
 * 图标字体则要么打进包里变大，要么走 CDN —— 而这个应用要能离线用。
 *
 * 统一 16×16、1.5 描边、`currentColor`，所以主题切换和选中态自动跟着变。
 */

type P = { className?: string };

const box = {
  width: 16,
  height: 16,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};

/** 今日：日历翻开的一页 */
export const IconToday = (p: P): JSX.Element => (
  <svg {...box} {...p}>
    <rect x="2" y="3" width="12" height="11" rx="2" />
    <path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" />
    <circle cx="8" cy="10" r="1.2" fill="currentColor" stroke="none" />
  </svg>
);

/** 岗位：一摞卡片 */
export const IconJobs = (p: P): JSX.Element => (
  <svg {...box} {...p}>
    <rect x="2" y="5.5" width="12" height="8.5" rx="1.5" />
    <path d="M5.5 5.5V4a1.5 1.5 0 0 1 1.5-1.5h2A1.5 1.5 0 0 1 10.5 4v1.5" />
    <path d="M2 9h12" />
  </svg>
);

/** 投递：飞出去的纸 */
export const IconApply = (p: P): JSX.Element => (
  <svg {...box} {...p}>
    <path d="M14 2 7 9" />
    <path d="M14 2l-4.5 12-2.5-5-5-2.5L14 2z" />
  </svg>
);

/** 简历：一页文稿 */
export const IconFacts = (p: P): JSX.Element => (
  <svg {...box} {...p}>
    <path d="M3.5 1.8h6L12.5 5v9.2H3.5z" />
    <path d="M9.2 1.8V5h3.3M5.8 8.2h4.4M5.8 10.8h3" />
  </svg>
);

/** 练习：靶心 */
export const IconPractice = (p: P): JSX.Element => (
  <svg {...box} {...p}>
    <circle cx="8" cy="8" r="6" />
    <circle cx="8" cy="8" r="2.6" />
    <circle cx="8" cy="8" r="0.6" fill="currentColor" stroke="none" />
  </svg>
);

/** 题库：合起来的书 */
export const IconDrill = (p: P): JSX.Element => (
  <svg {...box} {...p}>
    <path d="M3 2.6h7.2a1.8 1.8 0 0 1 1.8 1.8v9H4.8A1.8 1.8 0 0 1 3 11.6z" />
    <path d="M3 11.6A1.8 1.8 0 0 1 4.8 9.8H12" />
  </svg>
);

/** 录音：话筒 */
export const IconInterview = (p: P): JSX.Element => (
  <svg {...box} {...p}>
    <rect x="6" y="1.8" width="4" height="7.5" rx="2" />
    <path d="M3.8 7.4a4.2 4.2 0 0 0 8.4 0M8 11.6v2.6" />
  </svg>
);

/** 复盘：回溯的箭头 */
export const IconReview = (p: P): JSX.Element => (
  <svg {...box} {...p}>
    <path d="M2.6 7.2A5.6 5.6 0 1 1 4 11.6" />
    <path d="M2 4.2v3.2h3.2" />
    <path d="M8 5.4V8l1.8 1.2" />
  </svg>
);

/** 设置：滑杆 */
export const IconSettings = (p: P): JSX.Element => (
  <svg {...box} {...p}>
    <path d="M2.5 4.5h11M2.5 11.5h11" />
    <circle cx="6" cy="4.5" r="1.8" />
    <circle cx="10.5" cy="11.5" r="1.8" />
  </svg>
);
