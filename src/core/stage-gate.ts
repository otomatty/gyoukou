/**
 * 段階の合否(仮想売買 → 少額の実弾)。gate-v2 の「仮想売買」の行を機械で判定する。
 *
 * 合格の条件:
 *   - 60営業日以上
 *   - 決済の漏れ・建玉の不一致が 0 件
 *   - 実測のスリッページが、想定の 1.5 倍以内
 *   - 成績が検証の想定の範囲内(実際の損益と、確定した足で再生した想定の損益の差が、
 *     偶然で説明できる範囲にある)
 *   - 実時間の判断と、確定した足での判断の食い違いが 2% 以内
 */

import { mean, sampleStd } from "./metrics";

export const STAGE_GATE_VERSION = "gate-v2/paper";

export interface StageInputs {
  days: Array<{
    pnl: number;
    expectedPnl: number | null;
    equityStart: number;
    decisionMismatches: number | null;
  }>;
  /** 約定ごとの、1株あたりのスリッページ(不利な向きが正)と株数。 */
  fills: Array<{ slippagePerShare: number | null; qty: number }>;
  /** 決済の漏れ(unflat_at_close)と建玉の不一致(position_mismatch)の件数。 */
  criticalIncidents: number;
  /** 想定のスリッページ(1株あたり、USD)。 */
  assumedSlippagePerShare: number;
  /** 1日あたりの判断の回数(30分ごとなら 13)。 */
  decisionsPerDay: number;
}

export interface StageCheck {
  id: string;
  label: string;
  value: number | null;
  threshold: number;
  passed: boolean;
}

export interface StageDecision {
  version: string;
  passed: boolean;
  checks: Array<StageCheck>;
}

export function evaluatePaperStage(inputs: StageInputs): StageDecision {
  const nDays = inputs.days.length;
  let shares = 0;
  let slippage = 0;
  for (const fill of inputs.fills) {
    if (fill.slippagePerShare === null) {
      continue;
    }
    shares += Math.abs(fill.qty);
    slippage += fill.slippagePerShare * Math.abs(fill.qty);
  }
  const avgSlippage = shares ? slippage / shares : null;
  const slippageLimit = inputs.assumedSlippagePerShare * 1.5;

  const reconciled = inputs.days.filter((d) => d.expectedPnl !== null);
  const diffs = reconciled.map((d) => (d.pnl - d.expectedPnl!) / d.equityStart);
  const std = sampleStd(diffs);
  const trackingT =
    diffs.length >= 2 && std > 0 ? (mean(diffs) / std) * Math.sqrt(diffs.length) : null;
  const mismatches = reconciled.reduce((sum, d) => sum + (d.decisionMismatches ?? 0), 0);
  const mismatchRate = reconciled.length
    ? mismatches / (reconciled.length * inputs.decisionsPerDay)
    : null;

  const checks: Array<StageCheck> = [
    { id: "days", label: "営業日数", value: nDays, threshold: 60, passed: nDays >= 60 },
    {
      id: "incidents",
      label: "決済の漏れ・建玉の不一致",
      value: inputs.criticalIncidents,
      threshold: 0,
      passed: inputs.criticalIncidents === 0,
    },
    {
      id: "slippage",
      label: "実測のスリッページ(1株あたり、USD)",
      value: avgSlippage,
      threshold: slippageLimit,
      passed: avgSlippage !== null && avgSlippage <= slippageLimit,
    },
    {
      id: "tracking",
      label: "想定との損益の差(t値、下振れ)",
      value: trackingT,
      threshold: -2,
      // 想定より良い分には上限を置かない。想定より悪いほうへ偏っていないかだけを見る。
      passed:
        trackingT !== null && trackingT >= -2 && reconciled.length >= Math.min(60, nDays) * 0.9,
    },
    {
      id: "decisions",
      label: "判断の食い違いの割合",
      value: mismatchRate,
      threshold: 0.02,
      passed: mismatchRate !== null && mismatchRate <= 0.02,
    },
  ];
  return { version: STAGE_GATE_VERSION, passed: checks.every((c) => c.passed), checks };
}
