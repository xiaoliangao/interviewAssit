// 窗口底色主题（设置 · 外观）。借鉴 Seedmux 的主题色盘：
// 色点的颜色在色盘上按「角度 = 色相，离中心的远近 = 饱和度」取；色点的位置同时是它在窗口底色里那团颜色的中心。
// 明暗把颜色往白（浅色）或往黑（深色）调，颗粒是一层本机生成的噪点。没有色点时不画底色，侧栏照旧透出系统材质。
import { useSyncExternalStore } from "react";
import { Appearance, events, type Theme, type ThemePoint } from "@/mygo";

export type { Theme, ThemePoint };

export const DEFAULT_THEME: Theme = {
  appearance: "system",
  points: [],
  lightness: 0.62,
  grain: 0,
};

type Snapshot = { theme: Theme; error?: string };
let snapshot: Snapshot = { theme: DEFAULT_THEME };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

export const getTheme = () => snapshot.theme;

// 只改其中几项。每次都在最新的主题上改：连着点两下（先「恢复默认」再「浅色」）时，第二下不会拿到点之前的旧值
export function patchTheme(
  patch: Partial<Theme> | ((theme: Theme) => Partial<Theme>),
  delay?: number,
) {
  const current = snapshot.theme;
  updateTheme(
    { ...current, ...(typeof patch === "function" ? patch(current) : patch) },
    delay,
  );
}

export function useTheme() {
  return useSyncExternalStore(subscribe, () => snapshot);
}

const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
export function useDark() {
  return useSyncExternalStore(
    (fn) => {
      darkQuery.addEventListener("change", fn);
      return () => darkQuery.removeEventListener("change", fn);
    },
    () => darkQuery.matches,
  );
}

// 拖动时每一下都重画，停手 250ms 后才存；切浅色 / 深色立刻存，窗口按钮和系统材质要跟着变
let saveTimer: number | undefined;
export function updateTheme(theme: Theme, delay = 250) {
  snapshot = { theme };
  applyTheme();
  emit();
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(async () => {
    try {
      await Appearance.save(snapshot.theme);
      if (snapshot.error) {
        snapshot = { theme: snapshot.theme };
        emit();
      }
    } catch (e) {
      snapshot = {
        theme: snapshot.theme,
        error: e instanceof Error ? e.message : String(e),
      };
      emit();
    }
  }, delay);
}

// 颗粒的纹理：按屏幕的实际像素生成一张单色噪点（每个像素一个随机灰度），背景按 CSS 像素铺。
// 原来用 SVG 的 feTurbulence，在 Retina 上按 1 倍渲染再放大，看起来是一颗颗斑点，不是细颗粒（11-30 改）。
function grainTexture() {
  const scale = Math.max(1, Math.round(window.devicePixelRatio || 1));
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const image = ctx.createImageData(canvas.width, canvas.height);
  for (let i = 0; i < image.data.length; i += 4) {
    const v = Math.random() * 255;
    image.data[i] = image.data[i + 1] = image.data[i + 2] = v;
    image.data[i + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  const root = document.documentElement;
  root.style.setProperty("--grain-image", `url(${canvas.toDataURL("image/png")})`);
  root.style.setProperty("--grain-size", `${size}px`);
}

export async function initTheme() {
  grainTexture();
  try {
    snapshot = { theme: await Appearance.get() };
  } catch {
    // 普通浏览器里没有后端，用默认
  }
  applyTheme();
  darkQuery.addEventListener("change", applyTheme);
  // 浏览器窗口是另一个页面：主窗口里改了主题色（存进 settings），这边跟着换（12-01 加）
  if (location.hash.startsWith("#/browser")) {
    try {
      events.dataChanged.on((change) => {
        if (change.table !== "settings") return;
        void Appearance.get()
          .then((theme) => {
            snapshot = { theme };
            applyTheme();
          })
          .catch(() => {});
      });
    } catch {}
  }
}

function applyTheme() {
  const root = document.documentElement;
  const { theme } = snapshot;
  if (theme.points.length === 0) {
    delete root.dataset.field;
    root.style.removeProperty("--field");
    root.style.removeProperty("--grain");
    return;
  }
  root.dataset.field = "";
  root.style.setProperty("--field", fieldBackground(theme, darkQuery.matches));
  root.style.setProperty("--grain", String(grainOpacity(theme.grain)));
}

export const grainOpacity = (grain: number) => Math.round(grain * 45) / 100;

// 底色：第一个色点铺满，每个色点在自己的位置上再晕开一团。明暗决定往白 / 黑里掺多少，正文的对比度始终够。
export function fieldBackground(theme: Theme, dark: boolean) {
  const l = theme.lightness;
  // 浅色往白里掺 60%–94%，深色往黑里掺 52%–85%；明暗往右是变亮。默认 0.62 时次要文字对比度过 4.5:1
  const tone = (color: string, extra = 0) =>
    dark
      ? `color-mix(in oklab, ${color}, black ${Math.min(92, Math.round(52 + (1 - l) * 33 + extra))}%)`
      : `color-mix(in oklab, ${color}, white ${Math.min(97, Math.round(60 + l * 34 + extra))}%)`;
  const blobs = theme.points.map(
    (p) =>
      `radial-gradient(85% 110% at ${pct(p.x)} ${pct(p.y)}, ${tone(p.color)} 0%, transparent 72%)`,
  );
  const base = tone(theme.points[0]!.color, 8);
  return [...blobs.reverse(), `linear-gradient(${base}, ${base})`].join(", ");
}

const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;

// ── 色盘坐标和颜色互换：角度 = 色相，半径 = 饱和度（OKLCH，亮度固定，这样不同色相看起来一样亮） ──

const MAX_CHROMA = 0.16;
const POINT_L = 0.74;

export function colorAt(x: number, y: number) {
  const dx = x - 0.5;
  const dy = y - 0.5;
  const r = Math.min(1, Math.hypot(dx, dy) / 0.5);
  const hue = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
  return oklchToHex(POINT_L, r * MAX_CHROMA, hue);
}

// 预设色块点下去时，色点挪到这个颜色在色盘上的位置；灰、黑、白落在中心
export function positionOf(hex: string) {
  const [, c, h] = hexToOklch(hex);
  const r = Math.min(1, c / MAX_CHROMA) * 0.5;
  const a = (h * Math.PI) / 180;
  return { x: 0.5 + r * Math.cos(a), y: 0.5 + r * Math.sin(a) };
}

function oklchToHex(L: number, C: number, h: number) {
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l_ = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
  const toByte = (v: number) => {
    const c = Math.min(1, Math.max(0, v));
    const s = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
    return Math.round(s * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${lin.map(toByte).join("")}`;
}

function hexToOklch(hex: string): [number, number, number] {
  const lin = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const [r, g, b] = lin;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [
    L,
    Math.hypot(A, B),
    ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360,
  ];
}
