// 分数双环（JOB-22）：外环简历匹配、内环目标匹配，0–100；未知的那一环只画虚线底槽。规则见 DESIGN.md「分数双环」。
type Score = number | null | undefined;

export function ScoreRing({
  resume,
  target,
  size = 32,
  className,
}: {
  resume: Score;
  target: Score;
  size?: number;
  className?: string;
}) {
  const width = Math.max(3, size * 0.11);
  const c = size / 2;
  const outer = (size - width) / 2;
  const rings: [Score, number, string][] = [
    [resume, outer, "var(--t1)"],
    [target, outer - width * 1.35, "var(--ring-b)"],
  ];
  const say = (v: Score) => (v == null ? "未知" : String(v));
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={`简历匹配 ${say(resume)}，目标匹配 ${say(target)}`}
      className={className}
    >
      {rings.map(([value, r, color]) => {
        const len = 2 * Math.PI * r;
        const known = value != null;
        return (
          <g key={r}>
            <circle
              cx={c}
              cy={c}
              r={r}
              fill="none"
              strokeWidth={width}
              stroke={known ? "var(--ring-track)" : "var(--ring-unknown)"}
              strokeDasharray={
                known ? undefined : `${width * 0.6} ${width * 0.9}`
              }
            />
            {known && value > 0 && (
              <circle
                cx={c}
                cy={c}
                r={r}
                fill="none"
                strokeWidth={width}
                strokeLinecap="round"
                stroke={color}
                strokeDasharray={`${(len * Math.min(value, 100)) / 100} ${len}`}
                transform={`rotate(-90 ${c} ${c})`}
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}
