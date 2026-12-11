/**
 * 「勝てる根拠」を多面的に確かめる研究の本体。
 *
 * gate-v2(合否の基準)は変えない。その上に、偶然や過剰適合で合格していないかを確かめる
 * 追加の点検(robustness-v1)を重ねる。点検の項目と基準は、実データの結果を見る前に決めた。
 */

import { datasetHash, toSessionSeries } from "../bars";
import type { DailyRow } from "../backtest";
import type { BarSeries, SessionSeries } from "../bars";
import { ALPACA_COST, IBKR_FIXED_COST, PAPER_COST, scaleCost } from "../cost";
import type { CostModel } from "../cost";
import { evaluateGate } from "../gate";
import type { GateDecision } from "../gate";
import { computeMetrics, mean, sampleStd, sharpeOf } from "../metrics";
import type { Metrics } from "../metrics";
import { computeTargets } from "../signals";
import { MOMENTUM_FAMILY, ORB_FAMILY } from "../strategy/family";
import type { GridAxes, OpeningRangeAxes, StrategyFamily, StrategyParams } from "../strategy/family";
import type { IntradayMomentumParams } from "../strategy/intraday-momentum";
import type { OpeningRangeBreakoutParams } from "../strategy/opening-range-breakout";
import { dayKeyToIso } from "../time";
import type { DayKey } from "../time";
import { backtestRange } from "../validation";
import { bootstrap, drawdownRisk } from "./bootstrap";
import type { BootstrapResult, DrawdownRisk } from "./bootstrap";
import { bySide, byYear, concentration } from "./breakdown";
import type { Concentration, SideRow, YearRow } from "./breakdown";
import { volTargetExposure } from "./exposure";
import { buildReturnsMatrix } from "./grid";
import { probabilityOfOverfitting } from "./pbo";
import type { PboResult } from "./pbo";
import { shuffleTest } from "./shuffle";
import type { ShuffleResult } from "./shuffle";
import { deflatedSharpe, minTrackRecordDays, periodSharpe, probabilisticSharpe } from "./stats";
import { walkForward } from "./walkforward";
import type { WalkForwardFold } from "./walkforward";

export const RESEARCH_VERSION = "research-v1";
export const SCORECARD_VERSION = "robustness-v1";

export type ResearchConfig = {
  symbol?: string;
  cost: CostModel;
  /** この日から検証期間。 */
  oosStart: DayKey;
  bootstrapSamples?: number;
  shuffleSamples?: number;
  walkForwardTrainDays?: number;
  walkForwardTestDays?: number;
  seed?: number;
} & (
  | { strategy?: typeof MOMENTUM_FAMILY.name; params: IntradayMomentumParams; axes?: GridAxes }
  | { strategy: typeof ORB_FAMILY.name; params: OpeningRangeBreakoutParams; axes?: never }
);

export interface ScoreCheck {
  id: string;
  label: string;
  value: number;
  threshold: number;
  /** "min" は value ≥ threshold、"max" は value ≤ threshold、"gt" は value > threshold で合格。 */
  rule: "min" | "max" | "gt";
  /**
   * evidence = 優位性の根拠を確かめる項目。判定(verdict)に使う。
   * risk = 運用上のリスクを見る項目。値動きの大きさで決まり、優位性の有無とは別なので、判定には使わない。
   */
  group: "evidence" | "risk";
  passed: boolean;
}

export interface Scorecard {
  version: string;
  checks: Array<ScoreCheck>;
  passed: number;
  total: number;
  /**
   * robust = gate に合格し、根拠の項目もすべて合格。
   * fragile = gate は合格したが、根拠の項目に落ちたものがある。
   * rejected = gate が不合格。
   */
  verdict: "robust" | "fragile" | "rejected";
}

export interface GridRow {
  id: string;
  params: StrategyParams;
  isSharpe: number;
  oosSharpe: number;
  oosTStat: number;
  oosAnnReturn: number;
  oosTrades: number;
}

export interface AlternativeRow {
  id: string;
  label: string;
  oos: Metrics;
}

export interface ResearchReport {
  version: string;
  symbol: string;
  dataset: { hash: string; startDate: string; endDate: string; nBars: number; nDays: number };
  config: {
    strategy: string;
    params: StrategyParams;
    cost: CostModel;
    oosStart: string;
    axes: GridAxes | OpeningRangeAxes;
    seed: number;
  };
  base: {
    inSample: Metrics;
    outOfSample: Metrics;
    outOfSampleCostScaled: Metrics;
    gate: GateDecision;
  };
  significance: {
    psr: number;
    dsr: number;
    /** 試した数だけで偶然に出る最大のシャープ(年率)。 */
    dsrBenchmarkSharpe: number;
    nTrials: number;
    minTrackRecordDays: number;
    bootstrap: BootstrapResult;
    shuffle: ShuffleResult;
  };
  robustness: {
    grid: Array<GridRow>;
    fractionPositive: number;
    medianOosSharpe: number;
    pbo: PboResult;
    walkForward: {
      folds: Array<WalkForwardFold>;
      sharpe: number;
      tStat: number;
      annReturn: number;
      maxDrawdown: number;
      nTrades: number;
      distinctChoices: number;
      trainTestCorrelation: number;
    };
  };
  breakdown: { years: Array<YearRow>; concentration: Concentration; sides: Array<SideRow> };
  costs: Array<{ label: string; cost: CostModel; oos: Metrics }>;
  risk: { next60Days: DrawdownRisk; next250Days: DrawdownRisk };
  alternatives: Array<AlternativeRow>;
  comparisons?: Array<{ id: string; label: string; correlation: number | null; days: number }>;
  equityCurve: Array<{ date: string; equity: number }>;
  scorecard: Scorecard;
}

function check(
  id: string,
  label: string,
  value: number,
  threshold: number,
  rule: ScoreCheck["rule"],
  group: ScoreCheck["group"] = "evidence",
): ScoreCheck {
  const passed =
    Number.isFinite(value) &&
    (rule === "min" ? value >= threshold : rule === "max" ? value <= threshold : value > threshold);
  return { id, label, value, threshold, rule, group, passed };
}

function plan<P extends StrategyParams, A>(family: StrategyFamily<P, A>, params: P, axes: A) {
  const flipped = family.flipShort(params);
  return {
    axes,
    variants: family.grid(params, axes),
    warmup: family.warmupDays(axes),
    base: family.create(params),
    flipped: family.create(flipped),
    flippedId: family.variantId(flipped),
    flippedLabel: flipped.allowShort ? "売りあり" : "買いだけ",
  };
}

function compareMomentum(
  session: SessionSeries,
  cost: CostModel,
  oosStart: DayKey,
  oosDaily: Array<DailyRow>,
): NonNullable<ResearchReport["comparisons"]>[number] {
  const momentum = MOMENTUM_FAMILY.create({ ...MOMENTUM_FAMILY.defaultParams, allowShort: false });
  const targets = computeTargets(session, momentum);
  const comparison = backtestRange(session, targets, cost, oosStart, null);
  const returnsByDay = new Map(
    comparison.daily.filter((row) => row.tradable).map((row) => [row.day, row.ret]),
  );
  const orbReturns: Array<number> = [];
  const momentumReturns: Array<number> = [];
  for (const { day, ret } of oosDaily) {
    const other = returnsByDay.get(day);
    if (other !== undefined) {
      orbReturns.push(ret);
      momentumReturns.push(other);
    }
  }
  const orbMean = mean(orbReturns);
  const momentumMean = mean(momentumReturns);
  let cross = 0;
  let orbSquares = 0;
  let momentumSquares = 0;
  for (const [i, ret] of orbReturns.entries()) {
    const a = ret - orbMean;
    const b = momentumReturns[i]! - momentumMean;
    cross += a * b;
    orbSquares += a * a;
    momentumSquares += b * b;
  }
  const denominator = Math.sqrt(orbSquares * momentumSquares);
  return {
    id: "h-001-long",
    label: "H-001 日中モメンタム(買いだけ)との日次の相関",
    correlation: denominator > 0 ? cross / denominator : null,
    days: orbReturns.length,
  };
}

export async function runResearch(
  bars: BarSeries,
  config: ResearchConfig,
): Promise<ResearchReport> {
  const seed = config.seed ?? 1;
  const session = toSessionSeries(bars);
  if (session.days.length < 60) {
    throw new Error("研究には60日以上の足が必要です");
  }
  const { params, cost, oosStart } = config;
  const strategy = config.strategy ?? MOMENTUM_FAMILY.name;
  const setup =
    config.strategy === ORB_FAMILY.name
      ? plan(ORB_FAMILY, config.params, ORB_FAMILY.axes)
      : plan(MOMENTUM_FAMILY, config.params, config.axes ?? MOMENTUM_FAMILY.axes);
  const firstDay = session.days[0]!.day;
  const lastDay = session.days.at(-1)!.day;
  const before = session.days.filter((d) => d.day < oosStart);
  const isEnd = before.length ? before.at(-1)!.day : null;

  // 基準の設定で売買を再生する。
  const targets = computeTargets(session, setup.base);
  const isResult = backtestRange(session, targets, cost, null, isEnd);
  const oosResult = backtestRange(session, targets, cost, oosStart, null);
  const inSample =
    isEnd === null
      ? computeMetrics({ daily: [], trades: [], initialEquity: 1 })
      : computeMetrics(isResult);
  const outOfSample = computeMetrics(oosResult);
  const outOfSampleCostScaled = computeMetrics(
    backtestRange(session, targets, scaleCost(cost, 2), oosStart, null),
  );
  const gate = evaluateGate(outOfSample, outOfSampleCostScaled);
  const oosDaily = oosResult.daily.filter((row) => row.tradable);
  const oosDays = oosDaily.map((row) => row.day);
  const oosReturns = Float64Array.from(oosDaily, (row) => row.ret);

  // 格子。どの設定でも sigma が有効になる日から始める。
  const { variants, warmup, axes } = setup;
  const gridStart = session.days[Math.min(warmup, session.days.length - 1)]!.day;
  const matrix = buildReturnsMatrix(session, variants, cost, gridStart, null, {}, strategy);
  const oosIndex = matrix.days.findIndex((day) => day >= oosStart);
  const split = oosIndex < 0 ? matrix.days.length : oosIndex;
  const grid: Array<GridRow> = matrix.runs.map((run) => {
    const oos = run.returns.subarray(split);
    const sharpe = sharpeOf(oos);
    let trades = 0;
    for (let i = split; i < run.tradesPerDay.length; i++) {
      trades += run.tradesPerDay[i]!;
    }
    return {
      id: run.variant.id,
      params: run.variant.params,
      isSharpe: sharpeOf(run.returns.subarray(0, split)),
      oosSharpe: sharpe,
      oosTStat: sharpe * Math.sqrt(oos.length / 252),
      oosAnnReturn: oos.length ? (oos.reduce((s, r) => s + r, 0) / oos.length) * 252 : 0,
      oosTrades: trades,
    };
  });
  const oosSharpes = grid.map((row) => row.oosSharpe).sort((a, b) => a - b);
  const fractionPositive = grid.filter((row) => row.oosSharpe > 0).length / grid.length;
  const medianOosSharpe = oosSharpes[Math.floor(oosSharpes.length / 2)]!;

  // 有意性。試した数は格子の数とする。
  const periodSharpes = matrix.runs.map((run) => periodSharpe(run.returns.subarray(split)));
  const trialsVariance = sampleStd(periodSharpes) ** 2;
  const { dsr, benchmark } = deflatedSharpe(oosReturns, variants.length, trialsVariance);
  const boot = bootstrap(oosReturns, { samples: config.bootstrapSamples ?? 2000, seed });
  const shuffle = shuffleTest(session, targets.target, targets.sigma, cost, oosStart, null, {
    samples: config.shuffleSamples ?? 1000,
    seed: seed + 1,
  });

  const pbo = probabilityOfOverfitting(matrix);
  const trainDays =
    config.walkForwardTrainDays ?? Math.min(504, Math.floor(matrix.days.length / 3));
  const testDays = config.walkForwardTestDays ?? Math.max(21, Math.floor(trainDays / 4));
  const wf = walkForward(matrix, { trainDays, testDays });

  const costs = [
    { label: "論文の前提", cost: PAPER_COST },
    { label: "論文の前提の2倍", cost: scaleCost(PAPER_COST, 2) },
    { label: "Alpaca(手数料なし + スリッページ $0.005)", cost: ALPACA_COST },
    { label: "IBKR 固定(1株 $0.005・最低 $1 + スリッページ $0.005)", cost: IBKR_FIXED_COST },
    {
      label: "約定代金の 0.132% + スリッページ $0.005",
      cost: {
        commissionPerShare: 0,
        slippagePerShare: 0.005,
        minCommissionPerOrder: 0,
        commissionPctNotional: 0.00132,
      },
    },
  ].map((row) => ({
    ...row,
    oos: computeMetrics(backtestRange(session, targets, row.cost, oosStart, null)),
  }));

  // 結果を見る前に決めた代わりの形。選ぶためではなく、並べて記録するために計算する。
  const alternatives: Array<AlternativeRow> = [];
  const flippedTargets = computeTargets(session, setup.flipped);
  alternatives.push({
    id: setup.flippedId,
    label: setup.flippedLabel,
    oos: computeMetrics(backtestRange(session, flippedTargets, cost, oosStart, null)),
  });
  for (const targetDailyVol of [0.0075, 0.01]) {
    const exposure = volTargetExposure(session, { targetDailyVol });
    alternatives.push({
      id: `vol-target-${targetDailyVol}`,
      label: `値動きに合わせて建玉を調整(目標 ${(targetDailyVol * 100).toFixed(2)}%/日、上限1倍)`,
      oos: computeMetrics(backtestRange(session, targets, cost, oosStart, null, { exposure })),
    });
  }

  const risk = {
    next60Days: drawdownRisk(oosReturns, 60, 0.1, { seed: seed + 2 }),
    next250Days: drawdownRisk(oosReturns, 250, 0.1, { seed: seed + 3 }),
  };
  const conc = concentration(oosReturns);

  const checks: Array<ScoreCheck> = [
    check("gate", "gate-v2 に合格", gate.passed ? 1 : 0, 1, "min"),
    check("is_sharpe", "戦略を決める期間のシャープがプラス", inSample.sharpe, 0, "gt"),
    check("dsr", "試した数で割り引いたシャープの確からしさ(DSR)", dsr, 0.95, "min"),
    check("bootstrap_lo", "シャープの90%区間の下限がプラス", boot.sharpe.lo, 0, "gt"),
    check("shuffle_p", "日の入れ替え検定の p 値", shuffle.pValue, 0.05, "max"),
    // PBO そのものは基準にしない。どの設定も同じくらい良い(望ましい)ときに 0.5 へ近づくため。
    // 代わりに「半分の期間で選んだ設定が、残りの半分でも勝てるか」を見る。
    check(
      "cscv_oos",
      "半分の期間で選んだ設定の、残り半分でのシャープ(中央値)",
      pbo.medianOosSharpe,
      0,
      "gt",
    ),
    check("walk_forward", "ウォークフォワードのシャープ", wf.sharpe, 0.5, "min"),
    check("grid_positive", "周りの設定でシャープがプラスの割合", fractionPositive, 0.8, "min"),
    check("concentration", "最も良い10日を除いた対数収益", conc.withoutTop10, 0, "gt"),
    check(
      "dd_risk",
      "60営業日で10%の下落に当たる確率",
      risk.next60Days.probHit,
      0.05,
      "max",
      "risk",
    ),
  ];
  const passed = checks.filter((c) => c.passed).length;
  const scorecard: Scorecard = {
    version: SCORECARD_VERSION,
    checks,
    passed,
    total: checks.length,
    verdict: !gate.passed
      ? "rejected"
      : checks.every((c) => c.group === "risk" || c.passed)
        ? "robust"
        : "fragile",
  };

  let equity = 1;
  const equityCurve = oosDaily.map((row) => {
    equity *= 1 + row.ret;
    return { date: dayKeyToIso(row.day), equity };
  });

  const report: ResearchReport = {
    version: RESEARCH_VERSION,
    symbol: config.symbol ?? "SPY",
    dataset: {
      hash: await datasetHash(bars),
      startDate: dayKeyToIso(firstDay),
      endDate: dayKeyToIso(lastDay),
      nBars: bars.length,
      nDays: session.days.length,
    },
    config: { strategy, params, cost, oosStart: dayKeyToIso(oosStart), axes, seed },
    base: { inSample, outOfSample, outOfSampleCostScaled, gate },
    significance: {
      psr: probabilisticSharpe(oosReturns),
      dsr,
      dsrBenchmarkSharpe: benchmark * Math.sqrt(252),
      nTrials: variants.length,
      minTrackRecordDays: minTrackRecordDays(oosReturns),
      bootstrap: boot,
      shuffle,
    },
    robustness: {
      grid,
      fractionPositive,
      medianOosSharpe,
      pbo,
      walkForward: {
        folds: wf.folds,
        sharpe: wf.sharpe,
        tStat: wf.tStat,
        annReturn: wf.annReturn,
        maxDrawdown: wf.maxDrawdown,
        nTrades: wf.nTrades,
        distinctChoices: wf.distinctChoices,
        trainTestCorrelation: wf.trainTestCorrelation,
      },
    },
    breakdown: {
      years: byYear(oosDays, oosReturns),
      concentration: conc,
      sides: bySide(oosResult.trades),
    },
    costs,
    risk,
    alternatives,
    equityCurve,
    scorecard,
  };
  if (strategy === ORB_FAMILY.name) {
    report.comparisons = [compareMomentum(session, cost, oosStart, oosDaily)];
  }
  return report;
}
