import { takeSeries } from "./bars";
import type { BarSeries } from "./bars";
import type { Metrics } from "./metrics";
import { dayKeyToIso, isoToDayKey, nyDayAndMinute } from "./time";
import type { DayKey } from "./time";

export const HOLDOUT_VERSION = "holdout-v1";
export const HOLDOUT_START: DayKey = isoToDayKey("2025-12-01");
export const HOLDOUT_START_ISO = dayKeyToIso(HOLDOUT_START);

export function splitHoldout(
  bars: BarSeries,
  start: DayKey,
): {
  research: BarSeries;
  holdoutBars: number;
  firstHoldoutDay: DayKey | null;
  lastHoldoutDay: DayKey | null;
} {
  const researchIndices = new Uint32Array(bars.length);
  let researchCount = 0;
  let firstHoldoutDay: DayKey | null = null;
  let lastHoldoutDay: DayKey | null = null;
  for (let i = 0; i < bars.length; i++) {
    const { day } = nyDayAndMinute(bars.ts[i]!);
    if (day < start) {
      researchIndices[researchCount++] = i;
    } else {
      firstHoldoutDay = Math.min(firstHoldoutDay ?? day, day);
      lastHoldoutDay = Math.max(lastHoldoutDay ?? day, day);
    }
  }
  const holdoutBars = bars.length - researchCount;
  return {
    research:
      holdoutBars === 0 ? bars : takeSeries(bars, researchIndices.subarray(0, researchCount)),
    holdoutBars,
    firstHoldoutDay,
    lastHoldoutDay,
  };
}

export function judgeFinalCheck(holdout: Metrics): {
  version: string;
  passed: boolean;
  sharpe: number;
} {
  const { sharpe } = holdout;
  return { version: HOLDOUT_VERSION, passed: Number.isFinite(sharpe) && sharpe > 0, sharpe };
}
