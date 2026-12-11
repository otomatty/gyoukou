import { describe, expect, it } from "vite-plus/test";
import { toSessionSeries } from "../src/core/bars";
import { PAPER_COST } from "../src/core/cost";
import { sharpeOf } from "../src/core/metrics";
import { bootstrap, drawdownRisk, resample } from "../src/core/research/bootstrap";
import { byYear, concentration } from "../src/core/research/breakdown";
import { volTargetExposure } from "../src/core/research/exposure";
import { DEFAULT_AXES, buildReturnsMatrix, paramGrid } from "../src/core/research/grid";
import { runNullcheck } from "../src/core/research/nullcheck";
import { probabilityOfOverfitting } from "../src/core/research/pbo";
import { runResearch } from "../src/core/research/report";
import {
  deflatedSharpe,
  expectedMaxSharpe,
  kurtosis,
  minTrackRecordDays,
  normalCdf,
  normalInv,
  probabilisticSharpe,
  skewness,
} from "../src/core/research/stats";
import { walkForward } from "../src/core/research/walkforward";
import { Rng } from "../src/core/rng";
import { DEFAULT_PARAMS } from "../src/core/strategy/intraday-momentum";
import { DEFAULT_PARAMS as ORB_PARAMS } from "../src/core/strategy/opening-range-breakout";
import { makeBars } from "../src/core/synthetic";

function normalReturns(n: number, mean: number, std: number, seed: number): Float64Array {
  const rng = new Rng(seed);
  return Float64Array.from({ length: n }, () => mean + std * rng.normal());
}

describe("統計の道具", () => {
  it("正規分布の関数が既知の値と一致する", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 7);
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 4);
    expect(normalCdf(-1.6449)).toBeCloseTo(0.05, 4);
    expect(normalInv(0.975)).toBeCloseTo(1.959964, 5);
    expect(normalInv(0.001)).toBeCloseTo(-3.090232, 5);
    for (const p of [0.01, 0.2, 0.5, 0.8, 0.99]) {
      expect(normalCdf(normalInv(p))).toBeCloseTo(p, 6);
    }
  });

  it("乱数が標準正規分布に従う", () => {
    const values = normalReturns(200_000, 0, 1, 7);
    expect(Math.abs(skewness(values))).toBeLessThan(0.03);
    expect(Math.abs(kurtosis(values) - 3)).toBeLessThan(0.06);
    expect(Math.abs(sharpeOf(values))).toBeLessThan(0.1);
  });

  it("PSR は期間が長いほど確からしくなり、試した数が多いほど DSR は下がる", () => {
    const short = normalReturns(250, 0.0005, 0.01, 1);
    const long = normalReturns(2500, 0.0005, 0.01, 1);
    expect(probabilisticSharpe(long)).toBeGreaterThan(probabilisticSharpe(short));
    expect(probabilisticSharpe(normalReturns(2500, 0, 0.01, 2))).toBeLessThan(0.9);
    const variance = 0.02 ** 2;
    expect(expectedMaxSharpe(1, variance)).toBe(0);
    expect(expectedMaxSharpe(100, variance)).toBeGreaterThan(expectedMaxSharpe(10, variance));
    expect(deflatedSharpe(long, 100, variance).dsr).toBeLessThan(
      deflatedSharpe(long, 2, variance).dsr,
    );
    expect(minTrackRecordDays(long)).toBeGreaterThan(100);
    expect(minTrackRecordDays(normalReturns(500, -0.001, 0.01, 3))).toBe(Infinity);
  });
});

describe("ブートストラップ", () => {
  it("並べ直しは元の値だけを使い、長さを保つ", () => {
    const source = Float64Array.from({ length: 50 }, (_, i) => i);
    const sample = resample(source, new Rng(1), 5);
    expect(sample.length).toBe(50);
    let consecutive = 0;
    for (let i = 1; i < sample.length; i++) {
      if (sample[i] === (sample[i - 1]! + 1) % 50) {
        consecutive++;
      }
    }
    // 平均5日のかたまりなので、8割ほどは前の日の続きになる。
    expect(consecutive).toBeGreaterThan(30);
  });

  it("優位性のない並びは有意にならず、ある並びは有意になる", () => {
    const none = bootstrap(normalReturns(1200, 0, 0.01, 11), { samples: 500 });
    expect(none.sharpe.lo).toBeLessThan(0);
    expect(none.pValue).toBeGreaterThan(0.05);
    const edge = bootstrap(normalReturns(1200, 0.001, 0.01, 11), { samples: 500 });
    expect(edge.sharpe.lo).toBeGreaterThan(0);
    expect(edge.pValue).toBeLessThan(0.01);
    expect(edge.sharpe.lo).toBeLessThan(edge.sharpe.point);
    expect(edge.sharpe.hi).toBeGreaterThan(edge.sharpe.point);
    expect(edge.probSharpeNonPositive).toBeLessThan(0.01);
  });

  it("下落の上限に当たる確率は、値動きが大きいほど高い", () => {
    const calm = drawdownRisk(normalReturns(1000, 0.0003, 0.004, 5), 60, 0.1, { samples: 500 });
    const wild = drawdownRisk(normalReturns(1000, 0.0003, 0.02, 5), 60, 0.1, { samples: 500 });
    expect(calm.probHit).toBeLessThan(0.02);
    expect(wild.probHit).toBeGreaterThan(0.3);
    expect(wild.drawdownP95).toBeGreaterThan(calm.drawdownP95);
  });
});

describe("内訳", () => {
  it("年ごとに分け、利益の偏りを測る", () => {
    const years = byYear([20231229, 20240102, 20240103], [0.01, 0.02, -0.01]);
    expect(years.map((y) => [y.year, y.days])).toEqual([
      [2023, 1],
      [2024, 2],
    ]);
    expect(years[1]!.totalReturn).toBeCloseTo(1.02 * 0.99 - 1, 12);
    const returns = [...Array(100).fill(0.0001), 0.05, 0.05];
    const c = concentration(returns);
    expect(c.totalLogReturn).toBeCloseTo(100 * Math.log1p(0.0001) + 2 * Math.log1p(0.05), 12);
    expect(c.withoutTop10).toBeCloseTo(92 * Math.log1p(0.0001), 12);
    expect(c.daysForHalfOfGain).toBe(2);
  });
});

describe("格子・ウォークフォワード・過剰適合の確率", () => {
  const bars = makeBars({ days: 200, seed: 4, trendDays: 0.3 });
  const session = toSessionSeries(bars);
  const variants = paramGrid(DEFAULT_PARAMS, {
    lookbackDays: [10, 14],
    decisionEveryMin: [30, 60],
    useVwap: [true],
    bandMult: [1],
  });
  const matrix = buildReturnsMatrix(session, variants, PAPER_COST, session.days[25]!.day, null);

  it("設定ごとの日次収益率の表を作る", () => {
    expect(paramGrid(DEFAULT_PARAMS).length).toBe(
      DEFAULT_AXES.lookbackDays.length * DEFAULT_AXES.decisionEveryMin.length * 2 * 3,
    );
    expect(variants.map((v) => v.params.minLookbackDays)).toEqual([8, 8, 10, 10]);
    expect(matrix.days.length).toBe(175);
    expect(matrix.runs.length).toBe(4);
    for (const run of matrix.runs) {
      expect(run.returns.length).toBe(175);
      expect(run.trades.length).toBeGreaterThan(0);
    }
  });

  it("過去の窓で選んだ設定を、次の窓に当てる", () => {
    const result = walkForward(matrix, { trainDays: 60, testDays: 30 });
    expect(result.folds.length).toBe(4);
    expect(result.returns.length).toBe(115);
    expect(result.folds[0]!.trainEnd).toBeLessThan(result.folds[0]!.testStart);
    expect(result.folds[1]!.testStart).toBeGreaterThan(result.folds[0]!.testEnd);
    // 選んだ設定のテスト期間の収益率と一致する。
    const first = result.folds[0]!;
    const run = matrix.runs.find((r) => r.variant.id === first.chosen)!;
    expect(Array.from(result.returns.subarray(0, 30))).toEqual(
      Array.from(run.returns.subarray(60, 90)),
    );
  });

  it("優位性のない設定の集まりでは、過剰適合の確率が 0.5 の近くになる", () => {
    const days = Array.from({ length: 1600 }, (_, i) => i);
    const runs = Array.from({ length: 30 }, (_, v) => ({
      variant: { id: `v${v}`, params: DEFAULT_PARAMS },
      returns: normalReturns(1600, 0, 0.01, 100 + v),
      tradesPerDay: new Uint16Array(1600),
      trades: [],
    }));
    const noise = probabilityOfOverfitting({ days, runs });
    expect(noise.combinations).toBe(12_870);
    expect(noise.pbo).toBeGreaterThan(0.3);
    expect(noise.pbo).toBeLessThan(0.7);
    // 1つだけ本当に良い設定があれば、過剰適合の確率は 0 に近づく。
    runs[7]!.returns = normalReturns(1600, 0.002, 0.01, 999);
    expect(probabilityOfOverfitting({ days, runs }).pbo).toBeLessThan(0.02);
  });

  it("値動きが大きい日は建玉を減らし、上限は1倍にする", () => {
    const exposure = volTargetExposure(session, { targetDailyVol: 0.005 });
    const values = session.days.slice(20).map((d) => exposure(d.day));
    expect(Math.max(...values)).toBeLessThanOrEqual(1);
    expect(Math.min(...values)).toBeGreaterThan(0);
    expect(values.some((v) => v < 1)).toBe(true);
    expect(exposure(session.days[3]!.day)).toBe(1);
  });
});

describe("研究の全体", () => {
  it("優位性のないデータは合格にしない", async () => {
    const bars = makeBars({ days: 260, seed: 21 });
    const session = toSessionSeries(bars);
    const report = await runResearch(bars, {
      params: DEFAULT_PARAMS,
      cost: PAPER_COST,
      oosStart: session.days[110]!.day,
      axes: {
        lookbackDays: [10, 14],
        decisionEveryMin: [30, 60],
        useVwap: [true, false],
        bandMult: [1],
      },
      bootstrapSamples: 200,
      shuffleSamples: 100,
    });
    expect(report.scorecard.verdict).toBe("rejected");
    expect(report.scorecard.total).toBe(10);
    expect(report.robustness.grid.length).toBe(8);
    expect(report.significance.nTrials).toBe(8);
    expect(report.dataset.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(report.costs.length).toBe(5);
    expect(report.alternatives.length).toBe(3);
    // JSON にして保存できる(NaN や Infinity は null になる)。
    expect(() => JSON.stringify(report)).not.toThrow();
  }, 60_000);

  it("優位性を仕込んだデータでは、有意性の検定が反応する", async () => {
    const bars = makeBars({ days: 260, seed: 22, trendDays: 0.35 });
    const session = toSessionSeries(bars);
    const report = await runResearch(bars, {
      params: DEFAULT_PARAMS,
      cost: PAPER_COST,
      oosStart: session.days[110]!.day,
      axes: {
        lookbackDays: [10, 14],
        decisionEveryMin: [30, 60],
        useVwap: [true, false],
        bandMult: [1],
      },
      bootstrapSamples: 200,
      shuffleSamples: 100,
    });
    expect(report.base.outOfSample.sharpe).toBeGreaterThan(3);
    expect(report.significance.shuffle.pValue).toBeLessThan(0.02);
    expect(report.significance.bootstrap.sharpe.lo).toBeGreaterThan(0);
    expect(report.significance.dsr).toBeGreaterThan(0.95);
    expect(report.robustness.fractionPositive).toBe(1);
    expect(report.scorecard.checks.find((c) => c.id === "shuffle_p")!.passed).toBe(true);
  }, 60_000);

  it("ランダムウォークでは gate-v2 に合格しない", async () => {
    const result = await runNullcheck(3, 120, 60);
    expect(result.nSeeds).toBe(3);
    expect(result.nPassed).toBe(0);
    expect(result.sharpe.min).toBeLessThanOrEqual(result.sharpe.max);
    await expect(runNullcheck(0, 10, 5)).rejects.toThrow();
    await expect(runNullcheck(1, 10, 11)).rejects.toThrow();
  }, 60_000);

  it("寄り付きのレンジブレイクの点検は日中モメンタムと異なる結果を返す", async () => {
    const momentum = await runNullcheck(2, 120, 60);
    const orb = await runNullcheck(2, 120, 60, ORB_PARAMS, PAPER_COST, "opening-range-breakout");

    expect(orb.nSeeds).toBe(2);
    expect(orb.sharpe.mean).not.toBeCloseTo(momentum.sharpe.mean);
    expect(orb.zeroCostSharpeMean).not.toBeCloseTo(momentum.zeroCostSharpeMean);
  }, 60_000);
});
