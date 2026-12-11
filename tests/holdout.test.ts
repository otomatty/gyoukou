import { describe, expect, it } from "vite-plus/test";
import { prepareHoldout } from "../cli/holdout";
import { seriesFromBars } from "../src/core/bars";
import { HOLDOUT_START, judgeFinalCheck, splitHoldout } from "../src/core/holdout";
import { computeMetrics } from "../src/core/metrics";
import { isoToDayKey } from "../src/core/time";

function barsAt(...times: Array<string>) {
  return seriesFromBars(
    times.map((time) => ({
      ts: Date.parse(time),
      open: 100,
      high: 101,
      low: 99,
      close: 100,
      volume: 1,
    })),
  );
}

const before = "2025-11-28T15:00:00Z";
const beforeNyMidnight = "2025-12-01T04:59:00Z";
const atNyMidnight = "2025-12-01T05:00:00Z";
const later = "2026-12-01T15:00:00Z";

describe("取っておく期間の切り分け", () => {
  it("ニューヨークの開始日以降を外し、残した足の順序を保つ", () => {
    const bars = barsAt(later, beforeNyMidnight, atNyMidnight, before);
    expect(splitHoldout(bars, HOLDOUT_START)).toEqual({
      research: barsAt(beforeNyMidnight, before),
      holdoutBars: 2,
      firstHoldoutDay: isoToDayKey("2025-12-01"),
      lastHoldoutDay: isoToDayKey("2026-12-01"),
    });
  });

  it("取っておく期間に足がなければ元の系列を返す", () => {
    const bars = barsAt(before, beforeNyMidnight);
    const split = splitHoldout(bars, HOLDOUT_START);
    expect(split.research).toBe(bars);
    expect(split).toMatchObject({ holdoutBars: 0, firstHoldoutDay: null, lastHoldoutDay: null });
  });
});

describe("holdout-v1 の判定", () => {
  const metrics = computeMetrics({ daily: [], trades: [], initialEquity: 100_000 });

  it("有限で正のシャープなら合格にする", () => {
    expect(judgeFinalCheck({ ...metrics, sharpe: 0.83 })).toEqual({
      version: "holdout-v1",
      passed: true,
      sharpe: 0.83,
    });
  });

  it.each([0, -0.1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "シャープが %s なら不合格にする",
    (sharpe) => {
      expect(judgeFinalCheck({ ...metrics, sharpe }).passed).toBe(false);
    },
  );
});

describe("コマンドで取っておく期間を使う条件", () => {
  const bars = barsAt(before, atNyMidnight, later);

  it("既定では取っておく期間を外し、外した日付と本数を返す", () => {
    expect(prepareHoldout(bars, "oos-start", { "oos-start": "2021-01-01" })).toEqual({
      bars: barsAt(before),
      start: isoToDayKey("2021-01-01"),
      warning: "取っておく期間の足を外しました(2025-12-01〜2026-12-01、2 本)。",
    });
  });

  it.each(["oos-start", "start"] as const)("--%s が取っておく期間に入るとエラーにする", (option) => {
    expect(() => prepareHoldout(bars, option, { [option]: "2025-12-01" })).toThrow(
      `--${option} が取っておく期間`,
    );
  });

  it("取っておく期間を外して足が残らなければエラーにする", () => {
    expect(() => prepareHoldout(barsAt(later), "start", { start: "2025-11-28" })).toThrow(
      "使える足がありません",
    );
  });

  it("最後の確認では全期間の足を渡し、検証の開始日を固定する", () => {
    const prepared = prepareHoldout(bars, "oos-start", { "final-check": true });
    expect(prepared.bars).toBe(bars);
    expect(prepared.start).toBe(HOLDOUT_START);
    expect(prepared.warning).toBeUndefined();
    expect(prepared.finalCheck).toEqual({
      firstDay: isoToDayKey("2025-12-01"),
      lastDay: isoToDayKey("2026-12-01"),
    });
  });

  it("--final-check と --oos-start の併用をエラーにする", () => {
    expect(() =>
      prepareHoldout(bars, "oos-start", { "final-check": true, "oos-start": "2021-01-01" }),
    ).toThrow("--final-check と --oos-start は同時に指定できません");
  });

  it("最後の確認に使う足がなければエラーにする", () => {
    expect(() => prepareHoldout(barsAt(before), "oos-start", { "final-check": true })).toThrow(
      "取っておく期間(2025-12-01 以降)に足がありません",
    );
  });
});
