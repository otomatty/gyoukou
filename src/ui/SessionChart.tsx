import { useState } from "react";
import { ny } from "./format";

export interface ChartBar {
  ts: number;
  close: number;
  filled: boolean;
}
export interface ChartDecision {
  ts: number;
  upper: number | null;
  lower: number | null;
  target: number;
}
export interface ChartFill {
  ts: number;
  qty: number;
  price: number;
}

interface Props {
  openMs: number;
  closeMs: number;
  nowMs: number | null;
  bars: Array<ChartBar>;
  decisions: Array<ChartDecision>;
  fills: Array<ChartFill>;
  closeLeadMinutes: number;
}

const W = 880;
const H = 330;
const LEFT = 54;
const RIGHT = 866;
const TOP = 14;
const BOTTOM = 236;
const STRIP_Y = 262;
const STRIP_H = 18;
const MINUTE = 60_000;

/**
 * 1日を1枚の図にする。上が値動きとノイズ領域、下の帯が建玉(買い=青、売り=橙)。
 * 横軸は取引所の時刻(ニューヨーク)で、30分ごとの目盛りが判断の時刻に当たる。
 */
export function SessionChart({
  openMs,
  closeMs,
  nowMs,
  bars,
  decisions,
  fills,
  closeLeadMinutes,
}: Props) {
  const [hover, setHover] = useState<number | null>(null);
  const x = (ts: number) => LEFT + ((ts - openMs) / (closeMs - openMs)) * (RIGHT - LEFT);

  const values: Array<number> = [];
  for (const bar of bars) {
    values.push(bar.close);
  }
  for (const d of decisions) {
    if (d.upper !== null) {
      values.push(d.upper);
    }
    if (d.lower !== null) {
      values.push(d.lower);
    }
  }
  const hasData = values.length > 0;
  let min = hasData ? Math.min(...values) : 0;
  let max = hasData ? Math.max(...values) : 1;
  const pad = (max - min) * 0.08 || max * 0.002 || 1;
  min -= pad;
  max += pad;
  const y = (price: number) => BOTTOM - ((price - min) / (max - min)) * (BOTTOM - TOP);

  const line = bars
    .map((bar, i) => `${i ? "L" : "M"}${x(bar.ts + MINUTE).toFixed(1)},${y(bar.close).toFixed(1)}`)
    .join("");
  const banded = decisions.filter((d) => d.upper !== null && d.lower !== null);
  // ノイズ領域は判断のたびに更新されるので、段々の形で描く。
  const stepPath = (pick: (d: ChartDecision) => number) =>
    banded
      .map((d, i) => {
        const x0 = x(d.ts + MINUTE);
        const next = banded[i + 1];
        const x1 = x(
          next ? next.ts + MINUTE : Math.min(closeMs, (bars.at(-1)?.ts ?? d.ts) + MINUTE),
        );
        return `${i ? "L" : "M"}${x0.toFixed(1)},${y(pick(d)).toFixed(1)}L${x1.toFixed(1)},${y(pick(d)).toFixed(1)}`;
      })
      .join("");
  const bandArea = banded
    .map((d, i) => {
      const x0 = x(d.ts + MINUTE);
      const next = banded[i + 1];
      const x1 = x(next ? next.ts + MINUTE : Math.min(closeMs, (bars.at(-1)?.ts ?? d.ts) + MINUTE));
      return `M${x0.toFixed(1)},${y(d.upper!).toFixed(1)}L${x1.toFixed(1)},${y(d.upper!).toFixed(1)}L${x1.toFixed(1)},${y(d.lower!).toFixed(1)}L${x0.toFixed(1)},${y(d.lower!).toFixed(1)}Z`;
    })
    .join("");

  // 建玉の帯。約定のたびに区切る。
  const segments: Array<{ from: number; to: number; qty: number }> = [];
  let position = 0;
  let since = openMs;
  const lastTs = Math.min(closeMs, nowMs ?? (bars.at(-1)?.ts ?? openMs) + MINUTE);
  for (const fill of fills) {
    if (position !== 0) {
      segments.push({ from: since, to: fill.ts, qty: position });
    }
    position += fill.qty;
    since = fill.ts;
  }
  if (position !== 0) {
    segments.push({ from: since, to: lastTs, qty: position });
  }

  const ticks: Array<number> = [];
  for (let ts = openMs; ts <= closeMs; ts += 30 * MINUTE) {
    ticks.push(ts);
  }
  const priceTicks = hasData ? [0.1, 0.5, 0.9].map((t) => min + (max - min) * t) : [];

  const hovered = hover !== null ? bars[hover] : undefined;
  const onMove = (event: React.MouseEvent<SVGRectElement>) => {
    if (!bars.length) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientX - rect.left) / rect.width;
    const ts = openMs + ratio * (closeMs - openMs) - MINUTE;
    let best = 0;
    for (let i = 1; i < bars.length; i++) {
      if (Math.abs(bars[i]!.ts - ts) < Math.abs(bars[best]!.ts - ts)) {
        best = i;
      }
    }
    setHover(best);
  };

  return (
    <div className="figure">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="当日の値動き、ノイズ領域、約定、建玉">
        {priceTicks.map((price) => (
          <g key={price}>
            <line x1={LEFT} x2={RIGHT} y1={y(price)} y2={y(price)} stroke="var(--grid)" />
            <text x={LEFT - 8} y={y(price) + 4} textAnchor="end">
              {price.toFixed(2)}
            </text>
          </g>
        ))}
        {ticks.map((ts, i) => (
          <g key={ts}>
            <line x1={x(ts)} x2={x(ts)} y1={BOTTOM} y2={BOTTOM + 5} stroke="var(--line-strong)" />
            {i % 2 === 0 && (
              <text x={x(ts)} y={STRIP_Y + STRIP_H + 18} textAnchor="middle">
                {ny(ts)}
              </text>
            )}
          </g>
        ))}
        <line x1={LEFT} x2={RIGHT} y1={BOTTOM} y2={BOTTOM} stroke="var(--line-strong)" />
        {/* 引けの決済に入る時間帯。 */}
        <rect
          x={x(closeMs - closeLeadMinutes * MINUTE)}
          y={TOP}
          width={x(closeMs) - x(closeMs - closeLeadMinutes * MINUTE)}
          height={BOTTOM - TOP}
          fill="var(--grid)"
        />
        {bandArea && <path d={bandArea} fill="var(--band)" />}
        {banded.length > 0 && (
          <path
            d={stepPath((d) => d.upper!)}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="1"
            strokeDasharray="4 3"
          />
        )}
        {banded.length > 0 && (
          <path
            d={stepPath((d) => d.lower!)}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="1"
            strokeDasharray="4 3"
          />
        )}
        {line && (
          <path
            d={line}
            fill="none"
            stroke="var(--ink)"
            strokeWidth="2"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}
        {fills.map((fill, i) => {
          const cx = x(fill.ts);
          const cy = y(fill.price);
          const up = fill.qty > 0;
          const points = up
            ? `${cx},${cy - 7} ${cx - 6},${cy + 4} ${cx + 6},${cy + 4}`
            : `${cx},${cy + 7} ${cx - 6},${cy - 4} ${cx + 6},${cy - 4}`;
          return (
            <polygon
              key={i}
              points={points}
              fill={up ? "var(--buy)" : "var(--sell)"}
              stroke="var(--panel)"
              strokeWidth="2"
            />
          );
        })}
        {/* 建玉の帯 */}
        <rect
          x={LEFT}
          y={STRIP_Y}
          width={RIGHT - LEFT}
          height={STRIP_H}
          fill="var(--grid)"
          rx="2"
        />
        {segments.map((seg, i) => (
          <g key={i}>
            <rect
              x={x(seg.from)}
              y={STRIP_Y}
              width={Math.max(2, x(seg.to) - x(seg.from) - 2)}
              height={STRIP_H}
              rx="2"
              fill={seg.qty > 0 ? "var(--buy)" : "var(--sell)"}
            />
            {x(seg.to) - x(seg.from) > 70 && (
              <text x={x(seg.from) + 6} y={STRIP_Y + 13} style={{ fill: "#fff", fontSize: 11 }}>
                {seg.qty > 0 ? "買い" : "売り"} {Math.abs(seg.qty)}株
              </text>
            )}
          </g>
        ))}
        <text x={LEFT - 8} y={STRIP_Y + 13} textAnchor="end">
          建玉
        </text>
        {nowMs !== null && nowMs >= openMs && nowMs <= closeMs && (
          <line
            x1={x(nowMs)}
            x2={x(nowMs)}
            y1={TOP}
            y2={STRIP_Y + STRIP_H}
            stroke="var(--accent)"
            strokeWidth="1"
          />
        )}
        {hovered && (
          <g>
            <line
              x1={x(hovered.ts + MINUTE)}
              x2={x(hovered.ts + MINUTE)}
              y1={TOP}
              y2={BOTTOM}
              stroke="var(--ink-3)"
              strokeDasharray="2 2"
            />
            <circle
              cx={x(hovered.ts + MINUTE)}
              cy={y(hovered.close)}
              r="4.5"
              fill="var(--ink)"
              stroke="var(--panel)"
              strokeWidth="2"
            />
          </g>
        )}
        {!hasData && (
          <text
            x={(LEFT + RIGHT) / 2}
            y={(TOP + BOTTOM) / 2}
            textAnchor="middle"
            style={{ fontSize: 13 }}
          >
            まだ足がありません。取引時間になると、ここに値動きが出ます。
          </text>
        )}
        <rect
          x={LEFT}
          y={TOP}
          width={RIGHT - LEFT}
          height={STRIP_Y + STRIP_H - TOP}
          fill="transparent"
          onMouseMove={onMove}
          onMouseLeave={() => setHover(null)}
        />
      </svg>
      {hovered && (
        <div
          className="tooltip"
          style={{
            left: `${(x(hovered.ts + MINUTE) / W) * 100}%`,
            top: `${(y(hovered.close) / H) * 100}%`,
          }}
        >
          {ny(hovered.ts + MINUTE)} 終値 ${hovered.close.toFixed(2)}
          {hovered.filled ? "(足がなく、直前の値で補完)" : ""}
        </div>
      )}
      <div className="legend">
        <span>
          <i className="swatch line" style={{ background: "var(--ink)" }} />
          終値(1分足)
        </span>
        <span>
          <i
            className="swatch"
            style={{ background: "var(--band)", outline: "1px dashed var(--accent)" }}
          />
          ノイズ領域(この外に出たら建てる)
        </span>
        <span>
          <i className="swatch" style={{ background: "var(--buy)" }} />
          買い ▲
        </span>
        <span>
          <i className="swatch" style={{ background: "var(--sell)" }} />
          売り ▼
        </span>
        <span>横軸は取引所の時刻(ニューヨーク)</span>
      </div>
    </div>
  );
}
