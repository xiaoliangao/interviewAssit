// 设置里的金额写法：微元 / 微美元 → 「¥12.30」「$0.0084」「<$0.0001」。人民币和美元分开写，不折算。

export function money(micro: number, sign: "¥" | "$") {
  if (micro === 0) return `${sign}0`;
  const v = micro / 1e6;
  if (v >= 0.01) return `${sign}${v.toFixed(2)}`;
  if (v >= 0.0001) return `${sign}${v.toFixed(4)}`;
  return `<${sign}0.0001`;
}

// 「¥12.30 + $0.0084」：只有美元时只写美元，都没有时写「¥0」
export function amount(cny: number, usd: number) {
  const parts = [];
  if (cny > 0 || usd === 0) parts.push(money(cny, "¥"));
  if (usd > 0) parts.push(money(usd, "$"));
  return parts.join(" + ");
}
