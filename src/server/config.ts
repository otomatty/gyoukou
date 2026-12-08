/** 環境変数から、実行時の設定を組み立てる。 */

import { ALPACA_LIVE_URL, ALPACA_PAPER_URL } from "../core/alpaca/client";
import type { AlpacaFeed } from "../core/alpaca/client";
import { PAPER_COST } from "../core/cost";
import type { CostModel } from "../core/cost";
import { DEFAULT_RISK_LIMITS } from "../core/risk";
import type { RiskLimits } from "../core/risk";
import { DEFAULT_PARAMS } from "../core/strategy/intraday-momentum";
import type { IntradayMomentumParams } from "../core/strategy/intraday-momentum";

export type TradingMode = "demo" | "paper" | "live";

export interface RuntimeConfig {
  mode: TradingMode;
  symbol: string;
  capital: number;
  /** 主の帳簿(証券会社に発注する)の戦略の設定。 */
  mainParams: IntradayMomentumParams;
  /** 並べて記録する影の帳簿(発注はせず、約定を計算するだけ)。null なら持たない。 */
  shadowParams: IntradayMomentumParams | null;
  shadowCost: CostModel;
  risk: RiskLimits;
  liveFeed: AlpacaFeed;
  historyFeed: AlpacaFeed;
  /** 引けの何分前に決済を始めるか。 */
  closeLeadMinutes: number;
  /** 寄り付きの何分前に準備を始めるか。 */
  prepareLeadMinutes: number;
  /** 何分までの足の欠けを、直前の終値で補うか。 */
  maxFillGapMinutes: number;
  /** 足が遅れているとき、何秒待ってから補うか。 */
  lateBarGraceSeconds: number;
  warmupDays: number;
  tradingUrl: string;
  dataUrl?: string;
}

export interface EnvLike {
  TRADING_MODE?: string;
  ALPACA_API_KEY_ID?: string;
  ALPACA_API_SECRET_KEY?: string;
  ALPACA_TRADING_URL?: string;
  ALPACA_DATA_URL?: string;
  ALPACA_LIVE_FEED?: string;
  LIVE_TRADING_CONFIRM?: string;
  SYMBOL?: string;
  CAPITAL_USD?: number | string;
  MAIN_ALLOW_SHORT?: string;
  RISK_DAILY_LOSS_PCT?: number | string;
  RISK_MAX_DRAWDOWN_PCT?: number | string;
  RISK_MAX_ORDERS_PER_DAY?: number | string;
  NOTIFY_WEBHOOK_URL?: string;
}

export const LIVE_CONFIRM_PHRASE = "I-ACCEPT-REAL-MONEY-RISK";

function numberOr(value: number | string | undefined, fallback: number): number {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : fallback;
}

export function resolveMode(env: EnvLike): { mode: TradingMode; note: string | null } {
  const wanted = env.TRADING_MODE ?? "demo";
  const hasKeys = Boolean(env.ALPACA_API_KEY_ID && env.ALPACA_API_SECRET_KEY);
  if (wanted === "demo") {
    return { mode: "demo", note: null };
  }
  if (!hasKeys) {
    return { mode: "demo", note: "Alpaca の鍵が設定されていないので、デモで動かしています" };
  }
  if (wanted === "live") {
    if (env.LIVE_TRADING_CONFIRM !== LIVE_CONFIRM_PHRASE) {
      return {
        mode: "paper",
        note: "実弾の確認の合言葉(LIVE_TRADING_CONFIRM)が無いので、ペーパー口座で動かしています",
      };
    }
    return { mode: "live", note: null };
  }
  return { mode: "paper", note: null };
}

export function buildConfig(env: EnvLike): RuntimeConfig & { modeNote: string | null } {
  const { mode, note } = resolveMode(env);
  const allowShort = env.MAIN_ALLOW_SHORT === "true";
  const mainParams = { ...DEFAULT_PARAMS, allowShort };
  return {
    mode,
    modeNote: note,
    symbol: env.SYMBOL ?? "SPY",
    capital: numberOr(env.CAPITAL_USD, 100_000),
    mainParams,
    // 主の帳簿と反対の形(売りあり/買いだけ)を、並べて記録する。
    shadowParams: { ...DEFAULT_PARAMS, allowShort: !allowShort },
    shadowCost: PAPER_COST,
    risk: {
      ...DEFAULT_RISK_LIMITS,
      dailyLossPct: numberOr(env.RISK_DAILY_LOSS_PCT, 0.01),
      maxDrawdownPct: numberOr(env.RISK_MAX_DRAWDOWN_PCT, 0.1),
      maxOrdersPerDay: Math.round(numberOr(env.RISK_MAX_ORDERS_PER_DAY, 20)),
    },
    liveFeed: env.ALPACA_LIVE_FEED === "sip" ? "sip" : "iex",
    historyFeed: "sip",
    closeLeadMinutes: 2,
    prepareLeadMinutes: 20,
    maxFillGapMinutes: 3,
    lateBarGraceSeconds: 25,
    warmupDays: 20,
    tradingUrl: env.ALPACA_TRADING_URL ?? (mode === "live" ? ALPACA_LIVE_URL : ALPACA_PAPER_URL),
    dataUrl: env.ALPACA_DATA_URL,
  };
}
