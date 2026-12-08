import { useState } from "react";

interface Point {
  label: string;
  value: number;
}

/** 1本の折れ線(資金の推移など)。なぞると値が出る。 */
export function LineChart({
  points,
  format,
  ariaLabel,
}: {
  points: Array<Point>;
  format: (value: number) => string;
  ariaLabel: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 880;
  const H = 220;
  const left = 54;
  const right = 866;
  const top = 12;
  const bottom = 186;
  if (points.length < 2) {
    return <p className="empty">表示できるデータがまだありません。</p>;
  }
  const values = points.map((p) => p.value);
  let min = Math.min(...values);
  let max = Math.max(...values);
  const pad = (max - min) * 0.08 || Math.abs(max) * 0.01 || 0.01;
  min -= pad;
  max += pad;
  const x = (i: number) => left + (i / (points.length - 1)) * (right - left);
  const y = (v: number) => bottom - ((v - min) / (max - min)) * (bottom - top);
  const path = points
    .map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`)
    .join("");
  const yTicks = [0.1, 0.5, 0.9].map((t) => min + (max - min) * t);
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(t * (points.length - 1)));
  const hovered = hover !== null ? points[hover] : undefined;
  return (
    <div className="figure">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={ariaLabel}>
        {yTicks.map((v) => (
          <g key={v}>
            <line x1={left} x2={right} y1={y(v)} y2={y(v)} stroke="var(--grid)" />
            <text x={left - 8} y={y(v) + 4} textAnchor="end">
              {format(v)}
            </text>
          </g>
        ))}
        {xTicks.map((i) => (
          <text key={i} x={x(i)} y={bottom + 18} textAnchor="middle">
            {points[i]!.label}
          </text>
        ))}
        <line x1={left} x2={right} y1={bottom} y2={bottom} stroke="var(--line-strong)" />
        <path
          d={`${path}L${x(points.length - 1)},${bottom}L${x(0)},${bottom}Z`}
          fill="var(--band)"
        />
        <path d={path} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" />
        {hovered && hover !== null && (
          <g>
            <line
              x1={x(hover)}
              x2={x(hover)}
              y1={top}
              y2={bottom}
              stroke="var(--ink-3)"
              strokeDasharray="2 2"
            />
            <circle
              cx={x(hover)}
              cy={y(hovered.value)}
              r="4.5"
              fill="var(--accent)"
              stroke="var(--panel)"
              strokeWidth="2"
            />
          </g>
        )}
        <rect
          x={left}
          y={top}
          width={right - left}
          height={bottom - top}
          fill="transparent"
          onMouseMove={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            const ratio = (event.clientX - rect.left) / rect.width;
            setHover(
              Math.max(0, Math.min(points.length - 1, Math.round(ratio * (points.length - 1)))),
            );
          }}
          onMouseLeave={() => setHover(null)}
        />
      </svg>
      {hovered && hover !== null && (
        <div
          className="tooltip"
          style={{ left: `${(x(hover) / W) * 100}%`, top: `${(y(hovered.value) / H) * 100}%` }}
        >
          {hovered.label} {format(hovered.value)}
        </div>
      )}
    </div>
  );
}
