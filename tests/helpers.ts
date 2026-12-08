import { barAt } from "../src/core/bars";
import type { Bar, SessionSeries } from "../src/core/bars";
import { MINUTE_MS } from "../src/core/time";

export function barsOfDay(session: SessionSeries, index: number): Array<Bar> {
  const { start, end } = session.days[index]!;
  return Array.from({ length: end - start }, (_, i) => barAt(session, start + i));
}

/** 足の並びから、モックの Alpaca に渡す barSource を作る。 */
export function barSourceOf(session: SessionSeries) {
  return (_symbol: string, startMs: number, endMs: number): Array<Bar> => {
    const out: Array<Bar> = [];
    // 二分探索で開始位置を探す。
    let lo = 0;
    let hi = session.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (session.ts[mid]! < startMs) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    for (let i = lo; i < session.length && session.ts[i]! < endMs; i++) {
      out.push(barAt(session, i));
    }
    return out;
  };
}

export const afterBar = (bar: Bar) => bar.ts + MINUTE_MS;
