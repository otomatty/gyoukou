import type { BarSeries } from "../src/core/bars";
import { HOLDOUT_START, HOLDOUT_START_ISO, splitHoldout } from "../src/core/holdout";
import { dayKeyToIso, isoToDayKey } from "../src/core/time";
import type { DayKey } from "../src/core/time";

export function prepareHoldout(
  bars: BarSeries,
  startOption: "oos-start" | "start",
  values: { "oos-start"?: unknown; start?: unknown; "final-check"?: unknown },
): {
  bars: BarSeries;
  start: DayKey;
  warning?: string;
  finalCheck?: { firstDay: DayKey; lastDay: DayKey };
} {
  const requestedStart = values[startOption];
  const finalCheck = values["final-check"] === true;
  if (finalCheck && requestedStart !== undefined) {
    throw new Error("--final-check と --oos-start は同時に指定できません。");
  }
  const start = finalCheck ? HOLDOUT_START : isoToDayKey(String(requestedStart));
  if (!finalCheck && start >= HOLDOUT_START) {
    throw new Error(
      `--${startOption} が取っておく期間(${HOLDOUT_START_ISO} 以降)に入っています。最後の確認は validate --final-check で行います。`,
    );
  }

  const { research, holdoutBars, firstHoldoutDay, lastHoldoutDay } = splitHoldout(bars, HOLDOUT_START);
  if (finalCheck) {
    if (firstHoldoutDay === null || lastHoldoutDay === null) {
      throw new Error(`取っておく期間(${HOLDOUT_START_ISO} 以降)に足がありません。`);
    }
    return { bars, start, finalCheck: { firstDay: firstHoldoutDay, lastDay: lastHoldoutDay } };
  }
  if (research.length === 0) {
    throw new Error(`取っておく期間(${HOLDOUT_START_ISO} 以降)を外すと、使える足がありません。`);
  }
  const warning =
    firstHoldoutDay === null || lastHoldoutDay === null
      ? undefined
      : `取っておく期間の足を外しました(${dayKeyToIso(firstHoldoutDay)}〜${dayKeyToIso(lastHoldoutDay)}、${holdoutBars} 本)。`;
  return { bars: research, start, warning };
}
