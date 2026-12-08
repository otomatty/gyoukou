/**
 * 1分足の入れ物と検査。
 *
 * 研究では100万本を超える足を何度も再生するので、列ごとの型付き配列で持つ。
 */

import { sessionPosition } from "./time";
import type { DayKey } from "./time";

/** 1本の足。ts は足の始まりの UTC 時刻(エポックミリ秒)。 */
export interface Bar {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** 列ごとに持つ足の並び。 */
export interface BarSeries {
  length: number;
  ts: Float64Array;
  open: Float64Array;
  high: Float64Array;
  low: Float64Array;
  close: Float64Array;
  volume: Float64Array;
}

/** 取引時間内の足だけを時刻順に並べ、ニューヨークの日付と寄り付きからの分を付けたもの。 */
export interface SessionSeries extends BarSeries {
  day: Int32Array;
  minute: Int16Array;
  /** 日ごとの [開始位置, 終了位置)。データに現れた順。 */
  days: Array<{ day: DayKey; start: number; end: number }>;
}

export interface BarsReport {
  duplicateTs: number;
  nonpositivePrices: number;
  highBelowLow: number;
  openCloseOutsideRange: number;
  missingMinutes: number;
  continuousDays: number;
  sessionDays: number;
}

export const BAR_COLUMNS = ["ts", "open", "high", "low", "close", "volume"] as const;

export function emptySeries(length: number): BarSeries {
  return {
    length,
    ts: new Float64Array(length),
    open: new Float64Array(length),
    high: new Float64Array(length),
    low: new Float64Array(length),
    close: new Float64Array(length),
    volume: new Float64Array(length),
  };
}

export function seriesFromBars(bars: ReadonlyArray<Bar>): BarSeries {
  const series = emptySeries(bars.length);
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i]!;
    series.ts[i] = bar.ts;
    series.open[i] = bar.open;
    series.high[i] = bar.high;
    series.low[i] = bar.low;
    series.close[i] = bar.close;
    series.volume[i] = bar.volume;
  }
  return series;
}

export function barAt(series: BarSeries, index: number): Bar {
  return {
    ts: series.ts[index]!,
    open: series.open[index]!,
    high: series.high[index]!,
    low: series.low[index]!,
    close: series.close[index]!,
    volume: series.volume[index]!,
  };
}

/** 位置の並びで足を取り出す。 */
export function takeSeries(series: BarSeries, indices: ArrayLike<number>): BarSeries {
  const out = emptySeries(indices.length);
  for (let i = 0; i < indices.length; i++) {
    const j = indices[i]!;
    out.ts[i] = series.ts[j]!;
    out.open[i] = series.open[j]!;
    out.high[i] = series.high[j]!;
    out.low[i] = series.low[j]!;
    out.close[i] = series.close[j]!;
    out.volume[i] = series.volume[j]!;
  }
  return out;
}

/** 時刻順(同じ時刻は元の順)に並べ替えた位置を返す。 */
export function sortedOrder(ts: Float64Array): Uint32Array {
  const order = new Uint32Array(ts.length);
  let sorted = true;
  for (let i = 0; i < ts.length; i++) {
    order[i] = i;
    if (i > 0 && ts[i]! < ts[i - 1]!) {
      sorted = false;
    }
  }
  if (!sorted) {
    // TypedArray の sort は安定ではないので、位置を第2キーにする。
    order.sort((a, b) => ts[a]! - ts[b]! || a - b);
  }
  return order;
}

/** 取引時間内の足だけを残し、日付と分を付ける。 */
export function toSessionSeries(bars: BarSeries): SessionSeries {
  const order = sortedOrder(bars.ts);
  const keep: Array<number> = [];
  const dayList: Array<number> = [];
  const minuteList: Array<number> = [];
  for (let i = 0; i < order.length; i++) {
    const j = order[i]!;
    const position = sessionPosition(bars.ts[j]!);
    if (position) {
      keep.push(j);
      dayList.push(position.day);
      minuteList.push(position.minute);
    }
  }
  const taken = takeSeries(bars, keep);
  const days: SessionSeries["days"] = [];
  for (let i = 0; i < dayList.length; i++) {
    const last = days.at(-1);
    if (last && last.day === dayList[i]) {
      last.end = i + 1;
    } else {
      days.push({ day: dayList[i]!, start: i, end: i + 1 });
    }
  }
  return { ...taken, day: Int32Array.from(dayList), minute: Int16Array.from(minuteList), days };
}

/** 日付の範囲(両端を含む)で切り出す。境界は日単位。 */
export function sliceSessionByDay(
  session: SessionSeries,
  fromDay: DayKey | null,
  toDay: DayKey | null,
): SessionSeries {
  const selected = session.days.filter(
    (d) => (fromDay === null || d.day >= fromDay) && (toDay === null || d.day <= toDay),
  );
  const indices: Array<number> = [];
  const days: SessionSeries["days"] = [];
  for (const d of selected) {
    const start = indices.length;
    for (let i = d.start; i < d.end; i++) {
      indices.push(i);
    }
    days.push({ day: d.day, start, end: indices.length });
  }
  const taken = takeSeries(session, indices);
  return {
    ...taken,
    day: Int32Array.from(indices, (i) => session.day[i]!),
    minute: Int16Array.from(indices, (i) => session.minute[i]!),
    days,
  };
}

/** 価格の異常を足単位で、欠けを各日の観測範囲内の分単位で数える。 */
export function validateBars(bars: BarSeries): BarsReport {
  const seen = new Set<number>();
  let duplicateTs = 0;
  let nonpositivePrices = 0;
  let highBelowLow = 0;
  let openCloseOutsideRange = 0;
  for (let i = 0; i < bars.length; i++) {
    const ts = bars.ts[i]!;
    if (seen.has(ts)) {
      duplicateTs++;
    } else {
      seen.add(ts);
    }
    const open = bars.open[i]!;
    const high = bars.high[i]!;
    const low = bars.low[i]!;
    const close = bars.close[i]!;
    if (open <= 0 || high <= 0 || low <= 0 || close <= 0) {
      nonpositivePrices++;
    }
    if (high < low) {
      highBelowLow++;
    }
    if (open < low || close < low || open > high || close > high) {
      openCloseOutsideRange++;
    }
  }
  const session = toSessionSeries(bars);
  let missingMinutes = 0;
  let continuousDays = 0;
  for (const { start, end } of session.days) {
    let min = Infinity;
    let max = -Infinity;
    const unique = new Set<number>();
    for (let i = start; i < end; i++) {
      const minute = session.minute[i]!;
      unique.add(minute);
      if (minute < min) {
        min = minute;
      }
      if (minute > max) {
        max = minute;
      }
    }
    const missing = max - min + 1 - unique.size;
    missingMinutes += missing;
    if (missing === 0) {
      continuousDays++;
    }
  }
  return {
    duplicateTs,
    nonpositivePrices,
    highBelowLow,
    openCloseOutsideRange,
    missingMinutes,
    continuousDays,
    sessionDays: session.days.length,
  };
}

function parseTimestamp(text: string): number {
  // よくある形式(YYYY-MM-DDTHH:MM:SSZ)は自前で読む。100万行で Date.parse より速い。
  if (text.length === 20 && text.charCodeAt(19) === 90 && text.charCodeAt(10) === 84) {
    const y = Number(text.slice(0, 4));
    const mo = Number(text.slice(5, 7));
    const d = Number(text.slice(8, 10));
    const h = Number(text.slice(11, 13));
    const mi = Number(text.slice(14, 16));
    const s = Number(text.slice(17, 19));
    const ms = Date.UTC(y, mo - 1, d, h, mi, s);
    if (Number.isFinite(ms)) {
      return ms;
    }
  }
  if (/^\d+$/.test(text)) {
    // 整数はエポック秒・ミリ秒・ナノ秒のいずれかとして読む。
    const value = Number(text);
    if (value > 1e17) {
      return Math.round(value / 1e6);
    }
    if (value > 1e11) {
      return value;
    }
    return value * 1000;
  }
  let normalized = text.includes("T") ? text : text.replace(" ", "T");
  if (!/[zZ]|[+-]\d{2}:?\d{2}$/.test(normalized)) {
    normalized += "Z";
  }
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) {
    throw new Error(`時刻を読めません: ${text}`);
  }
  return ms;
}

/**
 * CSV を読む。ts・open・high・low・close・volume の列が必要。
 * ts は UTC またはタイムゾーン付きの時刻。時刻順(同じ時刻は元の順)に並べて返す。
 */
export function parseBarsCsv(text: string): BarSeries {
  const newline = text.indexOf("\n");
  const header = (newline < 0 ? text : text.slice(0, newline)).replace(/\r$/, "").split(",");
  const columns = BAR_COLUMNS.map((name) => header.indexOf(name));
  const missing = BAR_COLUMNS.filter((_, i) => columns[i]! < 0);
  if (missing.length) {
    throw new Error(`足の列がありません: ${missing.join(", ")}`);
  }
  const rows: Array<Array<number>> = [];
  let position = newline < 0 ? text.length : newline + 1;
  while (position < text.length) {
    let end = text.indexOf("\n", position);
    if (end < 0) {
      end = text.length;
    }
    let line = text.slice(position, end);
    position = end + 1;
    if (line.endsWith("\r")) {
      line = line.slice(0, -1);
    }
    if (!line) {
      continue;
    }
    const cells = line.split(",");
    const row = [parseTimestamp(cells[columns[0]!]!)];
    for (let c = 1; c < columns.length; c++) {
      const cell = cells[columns[c]!];
      row.push(cell === undefined || cell === "" ? Number.NaN : Number(cell));
    }
    rows.push(row);
  }
  const raw = emptySeries(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    raw.ts[i] = row[0]!;
    raw.open[i] = row[1]!;
    raw.high[i] = row[2]!;
    raw.low[i] = row[3]!;
    raw.close[i] = row[4]!;
    raw.volume[i] = row[5]!;
  }
  return takeSeries(raw, sortedOrder(raw.ts));
}

export function formatBarsCsv(bars: BarSeries): string {
  const lines = [BAR_COLUMNS.join(",")];
  for (let i = 0; i < bars.length; i++) {
    const ts = new Date(bars.ts[i]!).toISOString().replace(".000Z", "Z");
    lines.push(
      `${ts},${bars.open[i]},${bars.high[i]},${bars.low[i]},${bars.close[i]},${bars.volume[i]}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

/** 足の列をつなげる。 */
export function concatSeries(parts: ReadonlyArray<BarSeries>): BarSeries {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const out = emptySeries(length);
  let offset = 0;
  for (const part of parts) {
    out.ts.set(part.ts, offset);
    out.open.set(part.open, offset);
    out.high.set(part.high, offset);
    out.low.set(part.low, offset);
    out.close.set(part.close, offset);
    out.volume.set(part.volume, offset);
    offset += part.length;
  }
  return out;
}

/**
 * データの指紋(SHA-256)。足を全列で並べ替えてから、各値を 64ビット浮動小数の
 * ビッグエンディアンで並べたバイト列から計算する。同じ足の集まりなら順番によらず同じ値になる。
 */
export async function datasetHash(bars: BarSeries): Promise<string> {
  const order = Array.from({ length: bars.length }, (_, i) => i);
  const columns = [bars.ts, bars.open, bars.high, bars.low, bars.close, bars.volume];
  order.sort((a, b) => {
    for (const column of columns) {
      const diff = column[a]! - column[b]!;
      if (diff) {
        return diff;
      }
    }
    return 0;
  });
  const buffer = new ArrayBuffer(bars.length * 48);
  const view = new DataView(buffer);
  let offset = 0;
  for (const i of order) {
    for (const column of columns) {
      view.setFloat64(offset, column[i]!);
      offset += 8;
    }
  }
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
