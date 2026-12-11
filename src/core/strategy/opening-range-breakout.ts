/**
 * 寄り付きのレンジブレイク(研究台帳 H-003)。
 * 最初の連続した1分足でレンジを作り、始値から終値への向きに1日1回だけ建てる。
 * 以降の足で損切り、利確の順に判定し、どちらにも届かなければ引けで決済する。
 * 損切りと利確は、届いた値での約定を次の足の始値での決済で近似する。
 */

import type { Bar } from "../bars";
import { lastMinute, sessionPosition } from "../time";
import type { DayKey, SessionPosition } from "../time";
import type { Strategy, StrategyDiagnostics } from "./types";

export interface OpeningRangeBreakoutParams {
  /** 寄り付きのレンジの長さ(分)。既定 5。 */
  rangeMinutes: number;
  /** 利確の倍率。null なら利確なし。既定 10。 */
  targetR: number | null;
  /** 損切りはレンジの反対側か中央。既定は反対側。 */
  stop: "opposite" | "mid";
  /** 売りを許すか。既定 true。 */
  allowShort: boolean;
}

export const DEFAULT_PARAMS: OpeningRangeBreakoutParams = {
  rangeMinutes: 5,
  targetR: 10,
  stop: "opposite",
  allowShort: true,
};

export function validateParams({ rangeMinutes, targetR }: OpeningRangeBreakoutParams): void {
  if (!Number.isInteger(rangeMinutes) || rangeMinutes < 1 || rangeMinutes > 389) {
    throw new Error("rangeMinutes は1〜389の整数を指定してください");
  }
  if (targetR !== null && (!Number.isFinite(targetR) || targetR <= 0)) {
    throw new Error("targetR は null か正の数を指定してください");
  }
}

export function openingRangeVariantId(params: OpeningRangeBreakoutParams): string {
  return `orb-m${params.rangeMinutes}-t${params.targetR ?? "none"}-${params.stop}${params.allowShort ? "" : "-long"}`;
}

interface OpeningRangeBreakoutSnapshot {
  day: DayKey | null;
  nextMinute: number;
  open: number;
  high: number;
  low: number;
  rangeReady: boolean;
  target: -1 | 0 | 1;
  stopPrice: number;
  takeProfit: number | null;
  exitReason: "stop" | "target" | "close" | null;
}

function newDay(day: DayKey | null): OpeningRangeBreakoutSnapshot {
  return {
    day,
    nextMinute: 0,
    open: 0,
    high: 0,
    low: 0,
    rangeReady: false,
    target: 0,
    stopPrice: 0,
    takeProfit: null,
    exitReason: null,
  };
}

export class OpeningRangeBreakout implements Strategy<OpeningRangeBreakoutSnapshot> {
  readonly name = "opening-range-breakout";
  readonly params: OpeningRangeBreakoutParams;
  private state = newDay(null);

  constructor(params: OpeningRangeBreakoutParams = DEFAULT_PARAMS) {
    validateParams(params);
    this.params = { ...params };
  }

  isDecision(minute: number): boolean {
    return minute >= this.params.rangeMinutes - 1;
  }

  diagnostics(): StrategyDiagnostics {
    const { rangeReady, high, low } = this.state;
    return {
      sigma: rangeReady ? high - low : null,
      upper: rangeReady ? high : null,
      lower: rangeReady ? low : null,
      vwap: null,
    };
  }

  onBar(bar: Bar, position?: SessionPosition): number {
    const session = position ?? sessionPosition(bar.ts);
    if (!session) {
      return this.state.target;
    }
    const { day, minute } = session;
    if (day !== this.state.day) {
      this.state = newDay(day);
    }
    const state = this.state;
    if (!state.rangeReady) {
      // 分が飛んだ日は、時刻順の後続の足でも nextMinute に一致しない。
      if (minute !== state.nextMinute || minute >= this.params.rangeMinutes) {
        return 0;
      }
      if (minute === 0) {
        state.open = bar.open;
        state.high = bar.high;
        state.low = bar.low;
      } else {
        state.high = Math.max(state.high, bar.high);
        state.low = Math.min(state.low, bar.low);
      }
      state.nextMinute++;
      if (this.isDecision(minute)) {
        state.rangeReady = true;
        if (minute < lastMinute(day)) {
          this.enter(bar.close);
        }
      }
    } else if (state.target !== 0 && minute >= this.params.rangeMinutes) {
      const long = state.target === 1;
      if (long ? bar.low <= state.stopPrice : bar.high >= state.stopPrice) {
        state.exitReason = "stop";
      } else if (
        state.takeProfit !== null &&
        (long ? bar.high >= state.takeProfit : bar.low <= state.takeProfit)
      ) {
        state.exitReason = "target";
      } else if (minute === lastMinute(day)) {
        state.exitReason = "close";
      }
      if (state.exitReason !== null) {
        state.target = 0;
      }
    }
    return state.target;
  }

  private enter(ref: number): void {
    const state = this.state;
    const direction = ref > state.open ? 1 : ref < state.open && this.params.allowShort ? -1 : 0;
    if (direction === 0) {
      return;
    }
    const opposite = direction === 1 ? state.low : state.high;
    const stopPrice = this.params.stop === "mid" ? (state.high + state.low) / 2 : opposite;
    const risk = direction * (ref - stopPrice);
    if (!(risk > 0)) {
      return;
    }
    state.target = direction;
    state.stopPrice = stopPrice;
    const { targetR } = this.params;
    state.takeProfit = targetR === null ? null : ref + direction * targetR * risk;
  }

  snapshot(): OpeningRangeBreakoutSnapshot {
    return { ...this.state };
  }

  restore(snapshot: OpeningRangeBreakoutSnapshot): void {
    this.state = { ...snapshot };
  }
}
