import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vite-plus/test";
import { runBacktest } from "../src/core/backtest";
import { seriesFromBars, toSessionSeries } from "../src/core/bars";
import type { Bar } from "../src/core/bars";
import { PAPER_COST, ZERO_COST } from "../src/core/cost";
import { DEFAULT_AXES } from "../src/core/research/grid";
import { runResearch } from "../src/core/research/report";
import { computeTargets } from "../src/core/signals";
import {
  DEFAULT_PARAMS as MOMENTUM_PARAMS,
  IntradayMomentum,
} from "../src/core/strategy/intraday-momentum";
import { DEFAULT_PARAMS, OpeningRangeBreakout } from "../src/core/strategy/opening-range-breakout";
import type { OpeningRangeBreakoutParams } from "../src/core/strategy/opening-range-breakout";
import { makeBars } from "../src/core/synthetic";
import { MINUTE_MS, sessionOpenUtcMs } from "../src/core/time";
import { backtestRange, runValidation } from "../src/core/validation";

const day = 20240102;

function bar(minute: number, prices: Partial<Bar> = {}, date = day): Bar {
  return {
    ts: sessionOpenUtcMs(date) + minute * MINUTE_MS,
    open: 100,
    high: 103,
    low: 99,
    close: 102,
    volume: 100,
    ...prices,
  };
}

const range = Array.from({ length: 5 }, (_, minute) => bar(minute));
const entry = bar(5, { open: 104, high: 105, low: 103, close: 104 });
const after = bar(7);

function play(bars: Array<Bar>, params: Partial<OpeningRangeBreakoutParams> = {}) {
  const session = toSessionSeries(seriesFromBars(bars));
  const targets = computeTargets(session, new OpeningRangeBreakout({ ...DEFAULT_PARAMS, ...params }), {
    diagnostics: true,
  });
  return { session, ...targets };
}

describe("寄り付きのレンジブレイク", () => {
  it("4分の終値で買いを決め、5分の始値で建てる", () => {
    const { session, target, sigma, upper, lower, vwap } = play([...range, entry, bar(6), after]);
    expect(Array.from(target)).toEqual([0, 0, 0, 0, 1, 1, 0, 0]);
    expect(sigma.slice(0, 4).every(Number.isNaN)).toBe(true);
    expect([sigma[4], upper[4], lower[4], vwap[4]]).toEqual([4, 103, 99, Number.NaN]);
    const result = runBacktest(session, target, sigma, ZERO_COST);
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({ entryTs: entry.ts, entryPrice: 104, side: 1 });
    expect(result.daily[0]?.tradable).toBe(true);
    const strategy = new OpeningRangeBreakout();
    expect([3, 4, 5].map((minute) => strategy.isDecision(minute))).toEqual([false, true, true]);
  });

  it("陰線では売り、買いだけの設定と同値のレンジでは建てない", () => {
    const falling = [...range.slice(0, 4), bar(4, { close: 99 }), entry, after];
    expect(play(falling).target[4]).toBe(-1);
    expect(play(falling, { allowShort: false }).target[4]).toBe(0);
    expect(play([...range.slice(0, 4), bar(4, { close: 100 }), entry, after]).target[4]).toBe(0);
  });

  it("損切りに届いたら次の足の始値で決済し、翌日まで建て直さない", () => {
    const stop = bar(6, { low: 98 });
    const exit = bar(7, { open: 101, low: 100 });
    const nextDay = Array.from({ length: 6 }, (_, minute) => bar(minute, {}, 20240103));
    const { session, target, sigma } = play([...range, entry, stop, exit, bar(8), ...nextDay]);
    expect(Array.from(target.slice(4))).toEqual([1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0]);
    const trades = runBacktest(session, target, sigma, ZERO_COST).trades;
    expect(trades).toHaveLength(2);
    expect(trades[0]).toMatchObject({ exitTs: exit.ts, exitPrice: 101 });
  });

  it.each([
    { targetR: 10, price: 132 },
    { targetR: 5, price: 117 },
  ])("$targetR R の利確に届いた足で決済を決める", ({ targetR, price }) => {
    const before = bar(5, { high: price - 0.01, low: 100 });
    const hit = bar(6, { high: price, low: 100 });
    expect(Array.from(play([...range, before, hit, after], { targetR }).target.slice(4))).toEqual([
      1, 1, 0, 0,
    ]);
  });

  it("利確なしでは、利確水準を越えても引けで決済する", () => {
    const prices = Array.from({ length: 385 }, (_, i) =>
      bar(i + 5, { high: 150, low: 100, close: 110 }),
    );
    const { session, target, sigma } = play([...range, ...prices], { targetR: null });
    expect(target[388]).toBe(1);
    expect(target[389]).toBe(0);
    const { trades } = runBacktest(session, target, sigma, ZERO_COST);
    expect(trades[0]).toMatchObject({ exitTs: prices.at(-1)?.ts, exitPrice: 110 });
  });

  it("売りでは高値で損切り、安値で利確を判定する", () => {
    const falling = [...range.slice(0, 4), bar(4, { close: 99 })];
    const below = bar(5, { open: 98, high: 102, low: 96, close: 97 });
    for (const hit of [bar(6, { high: 103, low: 90 }), bar(6, { high: 102, low: 79 })]) {
      expect(Array.from(play([...falling, below, hit, after], { targetR: 5 }).target.slice(4))).toEqual([
        -1, -1, 0, 0,
      ]);
    }
  });

  it("同じ足で損切りと利確に届いたら損切りとして記録する", () => {
    const strategy = new OpeningRangeBreakout();
    for (const b of [...range, entry]) {
      strategy.onBar(b);
    }
    expect(strategy.onBar(bar(6, { high: 132, low: 99 }))).toBe(0);
    expect(strategy.snapshot().exitReason).toBe("stop");
  });

  it.each([101, 100.5])("中央の損切りが終値 %s と同じか上なら買わない", (close) => {
    const { target, sigma } = play(
      [...range.slice(0, 4), bar(4, { close }), entry, after],
      { stop: "mid" },
    );
    expect(target[4]).toBe(0);
    expect(sigma[4]).toBe(4);
  });

  it.each([0, 2])("レンジの %s 分の足が欠けた日は建てない", (missing) => {
    const { target, sigma } = play([...range.filter((_, i) => i !== missing), entry, after]);
    expect(target.every((value) => value === 0)).toBe(true);
    expect(sigma.every(Number.isNaN)).toBe(true);
  });

  it("後の足を変えてもそれより前の目標は変わらない", () => {
    const before = [...range, entry];
    const original = play([...before, bar(6, { low: 100 }), after]).target;
    const changed = play([...before, bar(6, { low: 98 }), after]).target;
    expect(changed.slice(0, before.length)).toEqual(original.slice(0, before.length));
    expect(changed[6]).toBe(0);
    expect(original[6]).toBe(1);
  });

  it.each([2, 6, 7])("状態を保存して %s 本目の後から再開しても同じ目標になる", (cut) => {
    const strategy = new OpeningRangeBreakout();
    const restored = new OpeningRangeBreakout();
    const bars = [...range, entry, bar(6, { low: 98 }), after];
    for (const b of bars.slice(0, cut)) {
      strategy.onBar(b);
    }
    // oxlint-disable-next-line unicorn/prefer-structured-clone -- JSON に保存してから読み戻す。
    restored.restore(JSON.parse(JSON.stringify(strategy.snapshot())));
    expect(restored.diagnostics()).toEqual(strategy.diagnostics());
    for (const b of bars.slice(cut)) {
      expect(restored.onBar(b)).toBe(strategy.onBar(b));
      expect(restored.diagnostics()).toEqual(strategy.diagnostics());
    }
  });

  it("レンジの分数と利確の倍率を検査する", () => {
    for (const rangeMinutes of [0, 390, 2.5]) {
      expect(() => new OpeningRangeBreakout({ ...DEFAULT_PARAMS, rangeMinutes })).toThrow();
    }
    for (const targetR of [0, -1, Infinity, Number.NaN]) {
      expect(() => new OpeningRangeBreakout({ ...DEFAULT_PARAMS, targetR })).toThrow();
    }
  });
});

describe("戦略を選べる検証と研究", () => {
  it("価格が一定でリターンにばらつきがない足では相関を計算できない", async () => {
    const bars = makeBars({ days: 65, seed: 42, volPerMin: 0 });
    const oosStart = toSessionSeries(bars).days[5]!.day;
    const report = await runResearch(bars, {
      strategy: "opening-range-breakout",
      params: DEFAULT_PARAMS,
      cost: PAPER_COST,
      oosStart,
      bootstrapSamples: 50,
      shuffleSamples: 20,
    });

    expect(report.comparisons?.[0]?.correlation).toBeNull();
  });

  it("H-003 の24通りを試し、共通の検証日で H-001 買いだけとの相関を出す", async () => {
    const bars = makeBars({ days: 70, seed: 42 });
    const session = toSessionSeries(bars);
    const oosStart = session.days[5]!.day;
    const options = { cost: PAPER_COST, oosStart, bootstrapSamples: 50, shuffleSamples: 20 };
    const strategy = "opening-range-breakout";
    const params = { ...DEFAULT_PARAMS, allowShort: false };
    const orb = await runResearch(bars, { ...options, strategy, params });
    const validation = await runValidation(bars, params, PAPER_COST, oosStart, { strategy });
    expect(validation.strategy).toEqual({ name: strategy, params });
    expect(validation.metrics.outOfSample).toEqual(orb.base.outOfSample);
    expect(orb.config.strategy).toBe(strategy);
    expect(orb.config.axes).toEqual({
      rangeMinutes: [5, 15, 30, 60],
      targetR: [5, 10, null],
      stop: ["opposite", "mid"],
    });
    const ids = orb.robustness.grid.map((row) => row.id);
    expect(ids).toHaveLength(24);
    expect(new Set(ids).size).toBe(24);
    expect(ids).toContain("orb-m5-t10-opposite-long");
    expect(ids.every((id) => id.endsWith("-long"))).toBe(true);
    expect(orb.significance.nTrials).toBe(24);
    expect(orb.alternatives.map((row) => row.id)).toEqual([
      "orb-m5-t10-opposite",
      "vol-target-0.0075",
      "vol-target-0.01",
    ]);

    const momentum = computeTargets(session, new IntradayMomentum({ ...MOMENTUM_PARAMS, allowShort: false }));
    const orbTargets = computeTargets(session, new OpeningRangeBreakout(params));
    const momentumDaily = backtestRange(session, momentum, PAPER_COST, oosStart, null).daily;
    const orbDaily = backtestRange(session, orbTargets, PAPER_COST, oosStart, null).daily;
    const pairs = momentumDaily.flatMap((row, i) =>
      row.tradable && orbDaily[i]!.tradable ? [[row.ret, orbDaily[i]!.ret] as const] : [],
    );
    const x = pairs.reduce((sum, [r]) => sum + r, 0);
    const y = pairs.reduce((sum, [, r]) => sum + r, 0);
    const xy = pairs.reduce((sum, [a, b]) => sum + a * b, 0);
    const xx = pairs.reduce((sum, [r]) => sum + r ** 2, 0);
    const yy = pairs.reduce((sum, [, r]) => sum + r ** 2, 0);
    const n = pairs.length;
    expect(orb.comparisons).toEqual([
      {
        id: "h-001-long",
        label: "H-001 日中モメンタム(買いだけ)との日次の相関",
        correlation: expect.closeTo((n * xy - x * y) / Math.sqrt((n * xx - x ** 2) * (n * yy - y ** 2)), 12),
        days: n,
      },
    ]);
    expect(n).toBeLessThan(orbDaily.length);

    const defaultReport = await runResearch(bars, { ...options, params: MOMENTUM_PARAMS });
    expect(defaultReport).not.toHaveProperty("comparisons");
    expect(defaultReport.config).toEqual({
      strategy: "intraday-momentum",
      params: MOMENTUM_PARAMS,
      cost: PAPER_COST,
      oosStart: "2024-01-09",
      axes: DEFAULT_AXES,
      seed: 1,
    });
  }, 60_000);

  it.each([
    [["validate", "--strategy", "orb", "--no-vwap"], /--no-vwap/],
    [["research", "--strategy", "unknown", "--symbol", "SPY"], /momentum または orb/],
    [["paper", "--strategy", "orb"], /Unknown option.*--strategy/],
  ])("CLI が戦略オプションの誤りを拒否する(%j)", (args, message) => {
    const result = spawnSync(process.execPath, ["--import", "tsx", "cli/main.ts", ...args], {
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(message);
  });
});
