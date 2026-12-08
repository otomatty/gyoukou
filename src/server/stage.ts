/** 段階の合否に使う実績を D1 から集める。 */

import { PAPER_COST } from "../core/cost";
import { evaluatePaperStage } from "../core/stage-gate";
import type { StageDecision, StageInputs } from "../core/stage-gate";
import { DEFAULT_PARAMS } from "../core/strategy/intraday-momentum";

interface D1Query {
  prepare(query: string): {
    bind(...values: Array<unknown>): { all<T>(): Promise<{ results: Array<T> }> };
    all<T>(): Promise<{ results: Array<T> }>;
  };
}

export async function loadStageInputs(db: D1Query, book = "main"): Promise<StageInputs> {
  const days = await db
    .prepare(
      "SELECT pnl, expected_pnl AS expectedPnl, equity_start AS equityStart, decision_mismatches AS decisionMismatches FROM daily_results WHERE book = ? ORDER BY day",
    )
    .bind(book)
    .all<StageInputs["days"][number]>();
  const fills = await db
    .prepare("SELECT slippage_per_share AS slippagePerShare, qty FROM fills WHERE book = ?")
    .bind(book)
    .all<StageInputs["fills"][number]>();
  const incidents = await db
    .prepare(
      'SELECT COUNT(*) AS n FROM journal WHERE kind = \'incident\' AND book = ? AND (fields LIKE \'%"type":"unflat_at_close"%\' OR fields LIKE \'%"type":"position_mismatch"%\')',
    )
    .bind(book)
    .all<{ n: number }>();
  return {
    days: days.results,
    fills: fills.results,
    criticalIncidents: incidents.results[0]?.n ?? 0,
    assumedSlippagePerShare: PAPER_COST.slippagePerShare,
    // 30分ごとの判断は1日13回。引けの足は比べないので12回。
    decisionsPerDay: Math.floor(390 / DEFAULT_PARAMS.decisionEveryMin) - 1,
  };
}

export async function paperStageDecision(db: D1Query): Promise<StageDecision> {
  return evaluatePaperStage(await loadStageInputs(db));
}
