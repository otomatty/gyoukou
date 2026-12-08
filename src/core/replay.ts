/** 足の並びをエンジンに1本ずつ渡して再生する。 */

import { barAt } from "./bars";
import type { SessionSeries } from "./bars";
import type { TradingEngine } from "./engine";
import type { DayKey } from "./time";

export interface ReplayOptions {
  /** この日から売買する。 */
  start: DayKey;
  /** この日まで売買する(含む)。 */
  end?: DayKey;
  /** 開始前に戦略へ渡す日数。 */
  warmupDays?: number;
}

export async function replay(
  session: SessionSeries,
  engine: TradingEngine,
  options: ReplayOptions,
): Promise<void> {
  const warmupDays = options.warmupDays ?? 20;
  if (!Number.isInteger(warmupDays) || warmupDays < 0) {
    throw new Error("warmupDays は0以上の整数を指定してください");
  }
  const before = session.days.filter((d) => d.day < options.start).slice(-warmupDays || Infinity);
  if (warmupDays > 0) {
    for (const { start, end } of before) {
      for (let i = start; i < end; i++) {
        engine.warmup(barAt(session, i));
      }
    }
  }
  for (const { day, start, end } of session.days) {
    if (day < options.start) {
      continue;
    }
    if (options.end !== undefined && day > options.end) {
      break;
    }
    for (let i = start; i < end; i++) {
      await engine.onBar(barAt(session, i));
    }
  }
}
