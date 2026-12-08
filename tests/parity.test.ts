/**
 * Python 版(otomatty/daytrade-bot)との突き合わせ。
 * tests/fixtures は tools/golden/make_fixtures.py が Python 版から書き出したもの。
 */
import { describe, expect, it } from "vite-plus/test";
import { readBarsFile, readJson } from "../cli/io";
import { runBacktest } from "../src/core/backtest";
import { toSessionSeries, validateBars } from "../src/core/bars";
import type { CostModel } from "../src/core/cost";
import { computeMetrics } from "../src/core/metrics";
import { computeTargets } from "../src/core/signals";
import { IntradayMomentum } from "../src/core/strategy/intraday-momentum";
import { dayKeyToIso, isoToDayKey } from "../src/core/time";
import { runValidation } from "../src/core/validation";

interface PyVariant {
  params: {
    lookback_days: number;
    min_lookback_days: number;
    decision_every_min: number;
    use_vwap: boolean;
    allow_short: boolean;
  };
  cost: {
    commission_per_share: number;
    slippage_per_share: number;
    min_commission_per_order: number;
  };
  targets: string;
  decisions: Array<{
    ts: string;
    sigma: number | null;
    upper: number | null;
    lower: number | null;
    vwap: number | null;
    target: number;
  }>;
  daily: Array<Record<string, number | string | boolean>>;
  trades: Array<Record<string, number | string>>;
  metrics: Record<string, number>;
  validation?: {
    metrics: Record<string, Record<string, number>>;
    gate: { passed: boolean; failed: Array<string> };
    oos_start: string;
  };
}
interface PyExpected {
  n_bars: number;
  bars_report: Record<string, number>;
  variants: Record<string, PyVariant>;
}

const close = (actual: number, expected: number, rel = 1e-9) =>
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(rel * Math.max(1, Math.abs(expected)));

const METRIC_KEYS: Array<[string, string]> = [
  ["n_days", "nDays"],
  ["total_return", "totalReturn"],
  ["cagr", "cagr"],
  ["ann_vol", "annVol"],
  ["sharpe", "sharpe"],
  ["t_stat", "tStat"],
  ["max_drawdown", "maxDrawdown"],
  ["n_trades", "nTrades"],
  ["win_rate", "winRate"],
  ["avg_trade_pnl", "avgTradePnl"],
  ["gross_pnl", "grossPnl"],
  ["total_cost", "totalCost"],
  ["net_pnl", "netPnl"],
];

function paramsOf(v: PyVariant) {
  return {
    lookbackDays: v.params.lookback_days,
    minLookbackDays: v.params.min_lookback_days,
    decisionEveryMin: v.params.decision_every_min,
    useVwap: v.params.use_vwap,
    allowShort: v.params.allow_short,
    bandMult: 1,
  };
}
function costOf(v: PyVariant): CostModel {
  return {
    commissionPerShare: v.cost.commission_per_share,
    slippagePerShare: v.cost.slippage_per_share,
    minCommissionPerOrder: v.cost.min_commission_per_order,
    commissionPctNotional: 0,
  };
}

for (const name of ["trend60", "gappy30"]) {
  describe(`Python 版との一致: ${name}`, () => {
    const bars = readBarsFile(`tests/fixtures/${name}.bars.csv.gz`);
    const expected = readJson<PyExpected>(`tests/fixtures/${name}.expected.json`);
    const session = toSessionSeries(bars);

    it("足の検査が一致する", () => {
      expect(bars.length).toBe(expected.n_bars);
      const report = validateBars(bars);
      expect(report.duplicateTs).toBe(expected.bars_report.duplicate_ts);
      expect(report.nonpositivePrices).toBe(expected.bars_report.nonpositive_prices);
      expect(report.highBelowLow).toBe(expected.bars_report.high_below_low);
      expect(report.openCloseOutsideRange).toBe(expected.bars_report.open_close_outside_range);
      expect(report.missingMinutes).toBe(expected.bars_report.missing_minutes);
      expect(report.continuousDays).toBe(expected.bars_report.continuous_days);
    });

    for (const [label, variant] of Object.entries(expected.variants)) {
      describe(label, () => {
        const strategy = new IntradayMomentum(paramsOf(variant));
        const targets = computeTargets(session, strategy, { diagnostics: true });
        const result = runBacktest(session, targets.target, targets.sigma, costOf(variant));

        it("足ごとの目標建玉が一致する", () => {
          const actual = Array.from(targets.target, (t) => (t > 0 ? "+" : t < 0 ? "-" : "0")).join(
            "",
          );
          expect(actual.length).toBe(variant.targets.length);
          expect(actual).toBe(variant.targets);
        });

        it("判断の根拠(sigma・上限・下限・VWAP)が一致する", () => {
          const byTs = new Map<number, Array<number>>();
          for (let i = 0; i < session.length; i++) {
            const list = byTs.get(session.ts[i]!) ?? [];
            list.push(i);
            byTs.set(session.ts[i]!, list);
          }
          const used = new Map<number, number>();
          for (const row of variant.decisions) {
            const ts = Date.parse(row.ts);
            const nth = used.get(ts) ?? 0;
            used.set(ts, nth + 1);
            const i = byTs.get(ts)![nth]!;
            for (const [key, series] of [
              ["sigma", targets.sigma],
              ["upper", targets.upper],
              ["lower", targets.lower],
              ["vwap", targets.vwap],
            ] as const) {
              const want = row[key];
              if (want === null) {
                expect(Number.isNaN(series[i]!)).toBe(true);
              } else {
                close(series[i]!, want, 1e-12);
              }
            }
          }
        });

        it("日次の損益が一致する", () => {
          expect(result.daily.length).toBe(variant.daily.length);
          result.daily.forEach((row, i) => {
            const want = variant.daily[i]!;
            expect(dayKeyToIso(row.day)).toBe(want.date);
            expect(row.tradable).toBe(want.tradable);
            expect(row.nOrders).toBe(want.n_orders);
            close(row.equityStart, want.equity_start as number);
            close(row.grossPnl, want.gross_pnl as number);
            close(row.cost, want.cost as number);
            close(row.pnl, want.pnl as number);
            close(row.equityEnd, want.equity_end as number);
          });
        });

        it("取引の一覧が一致する", () => {
          expect(result.trades.length).toBe(variant.trades.length);
          result.trades.forEach((trade, i) => {
            const want = variant.trades[i]!;
            expect(trade.entryTs).toBe(Date.parse(want.entry_ts as string));
            expect(trade.exitTs).toBe(Date.parse(want.exit_ts as string));
            expect(trade.side).toBe(want.side);
            expect(trade.qty).toBe(want.qty);
            close(trade.entryPrice, want.entry_price as number);
            close(trade.exitPrice, want.exit_price as number);
            close(trade.cost, want.cost as number);
            close(trade.pnl, want.pnl as number);
          });
        });

        it("成績の指標が一致する", () => {
          const metrics = computeMetrics(result) as unknown as Record<string, number>;
          for (const [py, ts] of METRIC_KEYS) {
            close(metrics[ts]!, variant.metrics[py]!, 1e-8);
          }
        });

        if (variant.validation) {
          it("検証期間を分けた成績と合否が一致する", async () => {
            const v = variant.validation!;
            const report = await runValidation(
              bars,
              paramsOf(variant),
              costOf(variant),
              isoToDayKey(v.oos_start),
            );
            const pairs = [
              ["in_sample", report.metrics.inSample],
              ["out_of_sample", report.metrics.outOfSample],
              ["out_of_sample_cost_scaled", report.metrics.outOfSampleCostScaled],
            ] as const;
            for (const [py, actual] of pairs) {
              for (const [pyKey, tsKey] of METRIC_KEYS) {
                close(
                  (actual as unknown as Record<string, number>)[tsKey]!,
                  v.metrics[py]![pyKey]!,
                  1e-8,
                );
              }
            }
            expect(report.gate.passed).toBe(v.gate.passed);
            expect(report.gate.failed.length).toBe(v.gate.failed.length);
          });
        }
      });
    }
  });
}
