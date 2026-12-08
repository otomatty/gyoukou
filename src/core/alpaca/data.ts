/** Alpaca から1分足を取得し、検証に使える形に整える。 */

import { concatSeries, emptySeries, sortedOrder, takeSeries } from "../bars";
import type { BarSeries } from "../bars";
import {
  MINUTE_MS,
  addDays,
  dayKey,
  dayKeyToIso,
  nyDayAndMinute,
  nyToUtcMs,
  sessionPosition,
} from "../time";
import type { DayKey } from "../time";
import type { AlpacaBar, AlpacaClient, AlpacaFeed } from "./client";

/** 日付の範囲を、両端を含む暦月ごとの範囲に分ける。 */
export function monthRanges(start: DayKey, end: DayKey): Array<[DayKey, DayKey]> {
  if (start > end) {
    throw new Error("開始日は終了日以前の日付を指定してください");
  }
  const ranges: Array<[DayKey, DayKey]> = [];
  let cursor = start;
  for (;;) {
    const year = Math.floor(cursor / 10_000);
    const month = Math.floor(cursor / 100) % 100;
    const nextMonth = month === 12 ? dayKey(year + 1, 1, 1) : dayKey(year, month + 1, 1);
    const last = addDays(nextMonth, -1);
    if (last >= end) {
      ranges.push([cursor, end]);
      return ranges;
    }
    ranges.push([cursor, last]);
    cursor = nextMonth;
  }
}

export function barsFromAlpaca(rows: ReadonlyArray<AlpacaBar>): BarSeries {
  const series = emptySeries(rows.length);
  rows.forEach((row, i) => {
    const ts = Date.parse(row.t);
    if (!Number.isFinite(ts)) {
      throw new Error(`Alpaca の足の時刻を読めません: ${row.t}`);
    }
    series.ts[i] = ts;
    series.open[i] = row.o;
    series.high[i] = row.h;
    series.low[i] = row.l;
    series.close[i] = row.c;
    series.volume[i] = row.v;
  });
  return series;
}

/** 通常の取引時間の足だけを、時刻順に残す。 */
export function sessionOnly(bars: BarSeries): BarSeries {
  const order = sortedOrder(bars.ts);
  const keep: Array<number> = [];
  for (const i of order) {
    if (sessionPosition(bars.ts[i]!)) {
      keep.push(i);
    }
  }
  return takeSeries(bars, keep);
}

/** ニューヨークの日付の範囲(両端を含む)から、通常の取引時間の1分足を取得する。 */
export async function fetchBarsRange(
  client: AlpacaClient,
  symbol: string,
  start: DayKey,
  end: DayKey,
  options: {
    feed?: AlpacaFeed;
    adjustment?: "raw" | "split" | "dividend" | "all";
    onMonth?: (first: DayKey, last: DayKey, count: number) => void;
    /**
     * これより後の足は求めない(UTC、エポックミリ秒)。
     * 無料プランは直近15分の SIP の足を取得できないので、当日を含む範囲ではこれで手前に止める。
     */
    endBeforeMs?: number;
  } = {},
): Promise<BarSeries> {
  const parts: Array<BarSeries> = [];
  for (const [first, last] of monthRanges(start, end)) {
    const startMs = nyToUtcMs(first, 0);
    let endMs = nyToUtcMs(last, 24 * 60 - 1) + 59_000;
    if (options.endBeforeMs !== undefined) {
      endMs = Math.min(endMs, options.endBeforeMs);
    }
    if (endMs <= startMs) {
      continue;
    }
    const rows = await client.getBars({
      symbol,
      start: new Date(startMs).toISOString(),
      end: new Date(endMs).toISOString(),
      feed: options.feed ?? "sip",
      adjustment: options.adjustment ?? "all",
    });
    const part = sessionOnly(barsFromAlpaca(rows));
    options.onMonth?.(first, last, part.length);
    parts.push(part);
  }
  return concatSeries(parts);
}

/**
 * 各日の最初と最後の足の間の欠けを、直前の終値と出来高0の足で補う。
 * 補った本数も返す。
 */
export function fillMissingMinutes(
  bars: BarSeries,
  maxGapMinutes = Infinity,
): { bars: BarSeries; filled: number } {
  const sorted = takeSeries(bars, sortedOrder(bars.ts));
  const extraTs: Array<number> = [];
  const extraClose: Array<number> = [];
  let prevDay = -1;
  let prevMinuteTs = 0;
  let prevClose = 0;
  for (let i = 0; i < sorted.length; i++) {
    const minuteTs = Math.floor(sorted.ts[i]! / MINUTE_MS) * MINUTE_MS;
    const { day } = nyDayAndMinute(minuteTs);
    if (day === prevDay) {
      const gap = (minuteTs - prevMinuteTs) / MINUTE_MS - 1;
      if (gap > 0 && gap <= maxGapMinutes) {
        for (let ts = prevMinuteTs + MINUTE_MS; ts < minuteTs; ts += MINUTE_MS) {
          extraTs.push(ts);
          extraClose.push(prevClose);
        }
      }
    }
    prevDay = day;
    prevMinuteTs = minuteTs;
    prevClose = sorted.close[i]!;
  }
  if (!extraTs.length) {
    return { bars: sorted, filled: 0 };
  }
  const extra = emptySeries(extraTs.length);
  extraTs.forEach((ts, i) => {
    extra.ts[i] = ts;
    extra.open[i] = extra.high[i] = extra.low[i] = extra.close[i] = extraClose[i]!;
    extra.volume[i] = 0;
  });
  const merged = concatSeries([sorted, extra]);
  return { bars: takeSeries(merged, sortedOrder(merged.ts)), filled: extraTs.length };
}

export function describeRange(start: DayKey, end: DayKey): string {
  return `${dayKeyToIso(start)}〜${dayKeyToIso(end)}`;
}
