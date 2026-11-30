// SHELL-04：web/src 的样式里不出现 DESIGN.md「颜色」表以外的颜色值。用法：bun scripts/check-design.ts
/// <reference types="node" />
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const design = await readFile(join(root, "DESIGN.md"), "utf8");
const colorSection = design.split("## 颜色")[1]?.split("\n## ")[0] ?? "";

const normalize = (value: string) => value.toLowerCase().replace(/\s+/g, "");
const colorPattern = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)|oklch\([^)]*\)|oklab\([^)]*\)/g;
const allowed = new Set((colorSection.match(colorPattern) ?? []).map(normalize));
if (allowed.size === 0) {
  console.error("DESIGN.md 里没找到颜色表");
  process.exit(2);
}

// Tailwind 自带调色板的类名（bg-white、text-red-500……）也算写死的颜色
const paletteClass =
  /\b(?:bg|text|border|ring|outline|fill|stroke|shadow|from|via|to|divide|placeholder|caret|accent|decoration)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})\b/g;

async function* files(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (/\.(css|tsx?)$/.test(entry.name) && entry.name !== "mygo.ts") yield path;
  }
}

const problems: string[] = [];
for await (const path of files(join(root, "web/src"))) {
  const lines = (await readFile(path, "utf8")).split("\n");
  lines.forEach((line, i) => {
    for (const value of line.match(colorPattern) ?? []) {
      // 运行时按你选的主题色拼出来的值（模板里带 ${}）不算写死的颜色
      if (value.includes("${")) continue;
      if (!allowed.has(normalize(value))) problems.push(`${path.slice(root.length)}:${i + 1}  ${value}`);
    }
    for (const value of line.match(paletteClass) ?? []) {
      problems.push(`${path.slice(root.length)}:${i + 1}  ${value}`);
    }
  });
}

if (problems.length > 0) {
  console.error(`DESIGN.md 以外的颜色 ${problems.length} 处：\n${problems.join("\n")}`);
  process.exit(1);
}
console.log(`SHELL-04 通过：web/src 只用了 DESIGN.md 里的 ${allowed.size} 个颜色值`);
