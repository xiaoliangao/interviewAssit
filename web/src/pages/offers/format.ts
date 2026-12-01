// 进度页和 Offer 对比共用的数字、日期写法。金额一律按人民币。

const pad = (n: number) => String(n).padStart(2, "0");
const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

// 微元 → 「¥38」「¥4.50」：整元不带小数
export function yuan(micro: number) {
  const cents = Math.round(micro / 10_000);
  return cents % 100 === 0 ? `¥${(cents / 100).toLocaleString("en-US")}` : `¥${(cents / 100).toFixed(2)}`;
}

export function percent(rate: number) {
  return `${Math.round(rate * 100)}%`;
}

export function md(ms: number) {
  const d = new Date(ms);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function mdWeek(ms: number) {
  return `${md(ms)} ${weekdays[new Date(ms).getDay()]}`;
}

export function hm(ms: number) {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function mdhm(ms: number) {
  return `${md(ms)} ${hm(ms)}`;
}
