// 设置 · 外观：主题色盘。结构借鉴 Seedmux 的主题编辑器：
// 色盘（上沿是浅色 / 深色 / 跟随系统，下沿是减、加色点）、一排预设色块，最下面是重置、明暗（波浪滑块）、颗粒（旋钮）。
// 不写标签和说明：每个控件有无障碍名称，悬停显示名称。
import { Contrast, Minus, Moon, Plus, RotateCcw, Sun } from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react";
import { Title } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  colorAt,
  DEFAULT_THEME,
  fieldBackground,
  grainOpacity,
  patchTheme,
  positionOf,
  type Theme,
  useDark,
  useTheme,
} from "@/app/theme";

// 预设色块（DESIGN.md「主题色预设」）
const PRESETS: [string, string][] = [
  ["#ffffff", "白"],
  ["#181818", "墨"],
  ["#3d4250", "石墨"],
  ["#ee8fb4", "粉"],
  ["#a68ad9", "紫"],
  ["#df655b", "红"],
  ["#ef9758", "橙"],
  ["#f1c955", "黄"],
  ["#6bc38a", "绿"],
  ["#6eb1de", "蓝"],
  ["#5d6a8a", "青灰"],
];

const MODES: { value: Theme["appearance"]; label: string; icon: typeof Sun }[] =
  [
    { value: "system", label: "跟随系统", icon: Contrast },
    { value: "light", label: "浅色", icon: Sun },
    { value: "dark", label: "深色", icon: Moon },
  ];

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export function AppearanceSettings() {
  const { theme, error } = useTheme();
  const dark = useDark();
  const [selected, setSelected] = useState(0);
  const sel = Math.min(selected, Math.max(0, theme.points.length - 1));

  // 都在最新的主题上改（patchTheme），不用这次渲染时拿到的 theme
  const movePoint = (i: number, x: number, y: number) =>
    patchTheme((t) => ({
      points: t.points.map((p, j) =>
        j === i ? { x, y, color: colorAt(x, y) } : p,
      ),
    }));

  const add = () =>
    patchTheme((t) => {
      const n = t.points.length;
      if (n >= 3) return {};
      // 新色点放在上一个的斜对面，颜色按位置取
      const last = t.points[n - 1];
      const angle = last
        ? Math.atan2(last.y - 0.5, last.x - 0.5) + (2 * Math.PI) / 3
        : -Math.PI / 4;
      const x = 0.5 + 0.34 * Math.cos(angle);
      const y = 0.5 + 0.34 * Math.sin(angle);
      setSelected(n);
      return { points: [...t.points, { x, y, color: colorAt(x, y) }] };
    });
  const remove = () => {
    patchTheme((t) => ({ points: t.points.filter((_, i) => i !== sel) }));
    setSelected(Math.max(0, sel - 1));
  };
  const pick = (color: string) => {
    const at = positionOf(color);
    patchTheme((t) =>
      t.points.length === 0
        ? { points: [{ ...at, color }] }
        : {
            points: t.points.map((p, i) => (i === sel ? { ...at, color } : p)),
          },
    );
    if (theme.points.length === 0) setSelected(0);
  };
  const current = theme.points[sel]?.color.toLowerCase();

  return (
    <div className="flex flex-col gap-8">
      <Title>外观</Title>
      {/* 整个色盘放在一块浅底上（和 Seedmux 的弹出面板一样），白色的把手和旋钮才看得清 */}
      <div className="flex w-full max-w-[360px] flex-col gap-3 rounded-[20px] bg-fill p-2">
        <Canvas
          theme={theme}
          dark={dark}
          selected={sel}
          onSelect={setSelected}
          onMove={movePoint}
        >
          <div className="absolute top-3 left-1/2 flex -translate-x-1/2 gap-1">
            {MODES.map((m) => {
              const Icon = m.icon;
              const on = theme.appearance === m.value;
              return (
                <ChipButton
                  key={m.value}
                  label={m.label}
                  pressed={on}
                  onClick={() => patchTheme({ appearance: m.value }, 0)}
                >
                  <Icon />
                </ChipButton>
              );
            })}
          </div>
          <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 gap-1">
            <ChipButton
              label="去掉选中的色点"
              disabled={theme.points.length === 0}
              onClick={remove}
            >
              <Minus />
            </ChipButton>
            <ChipButton
              label="加一个色点"
              disabled={theme.points.length >= 3}
              onClick={add}
            >
              <Plus />
            </ChipButton>
          </div>
        </Canvas>

        <div
          className="flex justify-between px-1.5 pt-1"
          role="radiogroup"
          aria-label="预设颜色"
        >
          {PRESETS.map(([color, name]) => (
            <button
              key={color}
              type="button"
              role="radio"
              aria-checked={current === color}
              aria-label={name}
              title={name}
              onClick={() => pick(color)}
              className={cn(
                "size-[22px] flex-none rounded-full outline-none transition-transform duration-120 ease-ui active:scale-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1",
                current === color && "outline-2 outline-offset-2 outline-t1",
              )}
              style={{
                background: color,
                boxShadow: "inset 0 0 0 0.5px var(--edge)",
              }}
            />
          ))}
        </div>

        <div className="flex items-center gap-3 pr-1">
          <Button
            variant="icon"
            aria-label="恢复默认颜色"
            title="恢复默认颜色"
            onClick={() =>
              patchTheme({
                points: DEFAULT_THEME.points,
                lightness: DEFAULT_THEME.lightness,
                grain: DEFAULT_THEME.grain,
              })
            }
          >
            <RotateCcw />
          </Button>
          <WavySlider
            label="底色明暗"
            value={theme.lightness}
            disabled={theme.points.length === 0}
            onChange={(lightness) => patchTheme({ lightness })}
          />
          <Dial
            label="颗粒"
            value={theme.grain}
            disabled={theme.points.length === 0}
            onChange={(grain) => patchTheme({ grain })}
          />
        </div>
      </div>
      {error && (
        <p className="-mt-5 mb-0 text-xs leading-4 text-seal">{error}</p>
      )}
    </div>
  );
}

// 色盘：底下是和窗口一样的底色预览，上面是可拖的色点。角度 = 色相，离中心越远越饱和。
// 点空白处把选中的色点挪过去。色点聚焦后方向键每次挪 2%。
function Canvas({
  theme,
  dark,
  selected,
  onSelect,
  onMove,
  children,
}: {
  theme: Theme;
  dark: boolean;
  selected: number;
  onSelect: (i: number) => void;
  onMove: (i: number, x: number, y: number) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef<number | null>(null);
  const at = (e: PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return [
      clamp01((e.clientX - r.left) / r.width),
      clamp01((e.clientY - r.top) / r.height),
    ] as const;
  };
  const start = (i: number, e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    ref.current!.setPointerCapture(e.pointerId);
    dragging.current = i;
    onSelect(i);
    onMove(i, ...at(e));
  };
  const keyMove = (i: number, e: KeyboardEvent) => {
    const p = theme.points[i]!;
    const step = e.shiftKey ? 0.08 : 0.02;
    const d = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    }[e.key];
    if (!d) return;
    e.preventDefault();
    onMove(i, clamp01(p.x + d[0]!), clamp01(p.y + d[1]!));
  };

  return (
    <div
      ref={ref}
      className="relative aspect-[6/5] w-full touch-none overflow-hidden rounded-xl bg-bg shadow-[0_0_0_0.5px_var(--edge)]"
      onPointerDown={(e) => theme.points.length > 0 && start(selected, e)}
      onPointerMove={(e) =>
        dragging.current !== null && onMove(dragging.current, ...at(e))
      }
      onPointerUp={() => (dragging.current = null)}
      onPointerCancel={() => (dragging.current = null)}
    >
      {theme.points.length > 0 && (
        <div
          aria-hidden
          className="theme-field absolute inset-0"
          style={{ "--field": fieldBackground(theme, dark) } as CSSProperties}
        >
          <div
            className="theme-grain absolute inset-0"
            style={{ "--grain": grainOpacity(theme.grain) } as CSSProperties}
          />
        </div>
      )}
      {theme.points.map((p, i) => (
        <button
          key={i}
          type="button"
          aria-label={`色点 ${i + 1}`}
          aria-pressed={i === selected}
          onPointerDown={(e) => {
            e.stopPropagation();
            start(i, e);
          }}
          onKeyDown={(e) => keyMove(i, e)}
          onFocus={() => onSelect(i)}
          className={cn(
            "absolute -translate-x-1/2 -translate-y-1/2 cursor-grab rounded-full border-4 outline-none transition-[width,height] duration-120 ease-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-t1 active:cursor-grabbing",
            i === selected ? "size-11" : "size-8",
          )}
          style={{
            left: `${p.x * 100}%`,
            top: `${p.y * 100}%`,
            background: p.color,
            borderColor: "#ffffff",
            boxShadow: "0 1px 4px var(--shade), 0 0 0 0.5px var(--edge)",
            zIndex: i === selected ? 2 : 1,
          }}
        />
      ))}
      <div className="contents" onPointerDown={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}

// 色盘上沿、下沿的小圆钮
function ChipButton({
  label,
  pressed,
  disabled,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClick}
      className={cn(
        "relative z-10 grid size-8 place-items-center rounded-full outline-none transition-colors duration-120 ease-ui focus-visible:outline-2 focus-visible:outline-t1 disabled:opacity-35 [&_svg]:size-4 [&_svg]:stroke-[1.75]",
        pressed
          ? "bg-raised text-t1 shadow-[0_1px_2px_var(--shade),0_0_0_0.5px_var(--edge)]"
          : "text-t2 hover:text-t1",
      )}
    >
      {children}
    </button>
  );
}

// 明暗：一条波浪线当轨道，竖着的胶囊当把手。方向键每次 2%（Shift 10%）。
function WavySlider({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  disabled?: boolean;
  onChange: (v: number) => void;
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const set = (e: PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    onChange(clamp01((e.clientX - r.left - 8) / (r.width - 16)));
  };
  return (
    <div
      ref={ref}
      role="slider"
      aria-label={label}
      title={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      aria-disabled={disabled}
      tabIndex={disabled ? -1 : 0}
      className={cn(
        "relative h-10 min-w-0 flex-1 touch-none rounded-md text-t2 outline-none focus-visible:outline-2 focus-visible:outline-t1",
        disabled && "pointer-events-none opacity-35",
      )}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        dragging.current = true;
        set(e);
      }}
      onPointerMove={(e) => dragging.current && set(e)}
      onPointerUp={() => (dragging.current = false)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 0.1 : 0.02;
        if (e.key === "ArrowLeft" || e.key === "ArrowDown")
          onChange(clamp01(value - step));
        else if (e.key === "ArrowRight" || e.key === "ArrowUp")
          onChange(clamp01(value + step));
        else return;
        e.preventDefault();
      }}
    >
      <svg
        className="absolute inset-x-2 top-1/2 h-4 w-[calc(100%-16px)] -translate-y-1/2"
        aria-hidden
      >
        <defs>
          <pattern id={id} width="16" height="16" patternUnits="userSpaceOnUse">
            <path
              d="M0 8 Q4 2 8 8 T16 8"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </pattern>
        </defs>
        <rect width="100%" height="16" fill={`url(#${CSS.escape(id)})`} />
      </svg>
      <span
        className="absolute top-1/2 h-8 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-raised shadow-[0_1px_3px_var(--shade),0_0_0_0.5px_var(--edge)] dark:bg-t1"
        style={{ left: `calc(8px + ${value} * (100% - 16px))` }}
      />
    </div>
  );
}

// 颗粒：旋钮。外圈 13 个刻度点，转到的点变深；上下或左右拖都能转，方向键每次 5%。
function Dial({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  disabled?: boolean;
  onChange: (v: number) => void;
}) {
  const start = useRef<{ x: number; y: number; value: number } | null>(null);
  const ticks = 13;
  const angle = -135 + value * 270;
  return (
    <div
      role="slider"
      aria-label={label}
      title={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      aria-disabled={disabled}
      tabIndex={disabled ? -1 : 0}
      className={cn(
        "relative size-12 flex-none touch-none rounded-full outline-none focus-visible:outline-2 focus-visible:outline-t1",
        disabled && "pointer-events-none opacity-35",
      )}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, y: e.clientY, value };
      }}
      onPointerMove={(e) => {
        const s = start.current;
        if (s)
          onChange(
            clamp01(s.value + (e.clientX - s.x - (e.clientY - s.y)) / 160),
          );
      }}
      onPointerUp={() => (start.current = null)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowDown")
          onChange(clamp01(value - 0.05));
        else if (e.key === "ArrowRight" || e.key === "ArrowUp")
          onChange(clamp01(value + 0.05));
        else return;
        e.preventDefault();
      }}
    >
      {Array.from({ length: ticks }, (_, i) => {
        const a = ((-135 + (i / (ticks - 1)) * 270 - 90) * Math.PI) / 180;
        const on = i / (ticks - 1) <= value + 1e-6 && value > 0;
        return (
          <i
            key={i}
            className={cn(
              "absolute size-[3px] rounded-full",
              on ? "bg-t1" : "bg-t2 opacity-40",
            )}
            style={{
              left: `calc(50% + ${Math.cos(a) * 22}px - 1.5px)`,
              top: `calc(50% + ${Math.sin(a) * 22}px - 1.5px)`,
            }}
          />
        );
      })}
      <span
        className="absolute inset-2.5 rounded-full bg-raised shadow-[0_1px_3px_var(--shade),0_0_0_0.5px_var(--edge)] dark:bg-t1"
        style={{ transform: `rotate(${angle}deg)` }}
      >
        <i className="absolute top-1 left-1/2 size-1 -translate-x-1/2 rounded-full bg-t1 dark:bg-on-ink" />
      </span>
    </div>
  );
}
