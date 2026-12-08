/**
 * 合否の基準。基準は版を付けて変える。結果を見てから基準を緩めない。
 *
 * gate-v2: 検証期間について、コスト込みのシャープ 0.8 以上、t値 2.0 以上、最大下落 20% 以内、
 * 取引 200 回以上、コストを2倍にしても累積収益率がプラス。
 */

import type { Metrics } from "./metrics";

export const GATE_VERSION = "gate-v2";

export interface GateThresholds {
  minSharpe: number;
  maxDrawdown: number;
  minTrades: number;
  costMultiplier: number;
  minTStat: number;
}

export const DEFAULT_GATE_THRESHOLDS: GateThresholds = {
  minSharpe: 0.8,
  maxDrawdown: 0.2,
  minTrades: 200,
  costMultiplier: 2,
  minTStat: 2,
};

export interface GateCheck {
  value: number;
  threshold: number;
  passed: boolean;
}

export interface GateDecision {
  gateVersion: string;
  passed: boolean;
  checks: Record<string, GateCheck>;
  failed: Array<string>;
}

export function evaluateGate(
  oos: Metrics,
  oosCostScaled: Metrics,
  thresholds: GateThresholds = DEFAULT_GATE_THRESHOLDS,
): GateDecision {
  const checks: Record<string, GateCheck> = {
    sharpe: {
      value: oos.sharpe,
      threshold: thresholds.minSharpe,
      passed: oos.sharpe >= thresholds.minSharpe,
    },
    tStat: {
      value: oos.tStat,
      threshold: thresholds.minTStat,
      passed: oos.tStat >= thresholds.minTStat,
    },
    maxDrawdown: {
      value: oos.maxDrawdown,
      threshold: thresholds.maxDrawdown,
      passed: oos.maxDrawdown <= thresholds.maxDrawdown,
    },
    nTrades: {
      value: oos.nTrades,
      threshold: thresholds.minTrades,
      passed: oos.nTrades >= thresholds.minTrades,
    },
    costScaledTotalReturn: {
      value: oosCostScaled.totalReturn,
      threshold: 0,
      passed: oosCostScaled.totalReturn > 0,
    },
  };
  const failed = Object.entries(checks)
    .filter(([, check]) => !check.passed)
    .map(([name]) => name);
  return { gateVersion: GATE_VERSION, passed: failed.length === 0, checks, failed };
}
