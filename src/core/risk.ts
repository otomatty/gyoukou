/**
 * リスクの制御。戦略は目標の向きを出すだけで、ここが発注を止める。
 *
 * - 1日の損失の上限: 含み損益を含む資金が当日の開始時点から一定の割合下がると、
 *   建玉を決済してその日の新規注文を止める。
 * - 最大下落: 資金の最高値から一定の割合下がると、建玉を決済して以後の新規注文を止める。
 * - 1日の注文数の上限: 達したら決済の注文だけを出せる。
 * - 緊急停止: 人が押す。解除するまで止まったままになる。
 * - 異常による停止: 発注エラーの連続、証券会社との建玉の不一致など。
 *
 * 分からないときは「建てない・すべて決済する」に倒す。
 */

import type { DayKey } from "./time";

export interface RiskLimits {
  /** 1日の損失の上限(資金に対する割合)。null で無効。 */
  dailyLossPct: number | null;
  /** 最高値からの下落の上限(割合)。null で無効。 */
  maxDrawdownPct: number | null;
  /** 1日の注文数の上限。null で無効。 */
  maxOrdersPerDay: number | null;
  /** 発注エラーが何回続いたら止めるか。null で無効。 */
  maxConsecutiveErrors: number | null;
}

export const DEFAULT_RISK_LIMITS: RiskLimits = {
  dailyLossPct: 0.01,
  maxDrawdownPct: 0.1,
  maxOrdersPerDay: 20,
  maxConsecutiveErrors: 3,
};

export const DISABLED_RISK_LIMITS: RiskLimits = {
  dailyLossPct: null,
  maxDrawdownPct: null,
  maxOrdersPerDay: null,
  maxConsecutiveErrors: null,
};

export function validateRiskLimits(limits: RiskLimits): void {
  for (const name of ["dailyLossPct", "maxDrawdownPct"] as const) {
    const value = limits[name];
    if (value !== null && (!Number.isFinite(value) || value < 0)) {
      throw new Error(`${name} は有限の0以上を指定してください`);
    }
  }
  for (const name of ["maxOrdersPerDay", "maxConsecutiveErrors"] as const) {
    const value = limits[name];
    if (value !== null && (!Number.isInteger(value) || value < 0)) {
      throw new Error(`${name} は0以上の整数を指定してください`);
    }
  }
}

export interface RiskState {
  day: DayKey | null;
  /** 当日の新規注文を止めている。翌日に解除される。 */
  haltedForDay: boolean;
  /** 人が解除するまで止まっている。 */
  stopped: boolean;
  stopReason: string | null;
  peakEquity: number | null;
  maxDrawdown: number;
  consecutiveErrors: number;
}

export interface RiskEvent {
  reason: string;
  [field: string]: unknown;
}

export class RiskManager {
  readonly limits: RiskLimits;
  state: RiskState = {
    day: null,
    haltedForDay: false,
    stopped: false,
    stopReason: null,
    peakEquity: null,
    maxDrawdown: 0,
    consecutiveErrors: 0,
  };

  constructor(limits: RiskLimits = DEFAULT_RISK_LIMITS) {
    validateRiskLimits(limits);
    this.limits = { ...limits };
  }

  get halted(): boolean {
    return this.state.haltedForDay || this.state.stopped;
  }

  /** 資金を観測し、停止の状態が変わったときに記録する値を返す。 */
  check(day: DayKey, equity: number, equityStart: number, nOrders: number): RiskEvent | null {
    const state = this.state;
    if (day !== state.day) {
      state.day = day;
      state.haltedForDay = false;
    }
    const marked = Number.isFinite(equity) ? equity : null;
    let peak = state.peakEquity ?? equityStart;
    if (marked !== null) {
      peak = Math.max(peak, marked);
      if (peak > 0) {
        state.maxDrawdown = Math.max(state.maxDrawdown, (peak - marked) / peak);
      }
    }
    state.peakEquity = peak;
    if (state.stopped) {
      return null;
    }

    const { maxDrawdownPct, dailyLossPct, maxOrdersPerDay } = this.limits;
    if (maxDrawdownPct !== null && (marked === null || marked <= peak * (1 - maxDrawdownPct))) {
      return this.stop("max_drawdown", { equity: marked, peakEquity: peak, limit: maxDrawdownPct });
    }
    if (state.haltedForDay) {
      return null;
    }
    if (dailyLossPct !== null && (marked === null || marked <= equityStart * (1 - dailyLossPct))) {
      state.haltedForDay = true;
      return { reason: "daily_loss_limit", equity: marked, equityStart, limit: dailyLossPct };
    }
    if (maxOrdersPerDay !== null && nOrders >= maxOrdersPerDay) {
      state.haltedForDay = true;
      return { reason: "max_orders_per_day", equity: marked, nOrders, limit: maxOrdersPerDay };
    }
    return null;
  }

  /** 人が解除するまで止める。すでに止まっていれば null。 */
  stop(reason: string, fields: Record<string, unknown> = {}): RiskEvent | null {
    if (this.state.stopped) {
      return null;
    }
    this.state.stopped = true;
    this.state.stopReason = reason;
    return { reason, ...fields };
  }

  /** 発注の成否を知らせる。エラーが続いたら止める。 */
  recordOrderResult(ok: boolean): RiskEvent | null {
    if (ok) {
      this.state.consecutiveErrors = 0;
      return null;
    }
    this.state.consecutiveErrors++;
    const limit = this.limits.maxConsecutiveErrors;
    if (limit !== null && this.state.consecutiveErrors >= limit) {
      return this.stop("consecutive_errors", { errors: this.state.consecutiveErrors, limit });
    }
    return null;
  }

  /** 人による解除。最高値は今の資金から数え直す。 */
  reset(equity: number | null): void {
    this.state.stopped = false;
    this.state.stopReason = null;
    this.state.haltedForDay = false;
    this.state.consecutiveErrors = 0;
    if (equity !== null) {
      this.state.peakEquity = equity;
    }
  }
}
