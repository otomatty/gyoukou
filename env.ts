import { defineEnv, number, oneOf, string, url } from "void/env";

export default defineEnv({
  /**
   * demo  = 口座なし。架空の値動きとモックの証券会社で全体を動かす。
   * paper = Alpaca のペーパー口座。本物の時価に、模擬の発注をする。
   * live  = 実弾。LIVE_TRADING_CONFIRM と、仮想売買の段階の合格が必要。
   */
  TRADING_MODE: oneOf(["demo", "paper", "live"]).default("demo"),
  ALPACA_API_KEY_ID: string().optional(),
  ALPACA_API_SECRET_KEY: string().optional(),
  ALPACA_TRADING_URL: url().optional(),
  ALPACA_DATA_URL: url().optional(),
  /** 実時間の足の配信元。無料プランは iex。SIP の実時間は有料プランが必要。 */
  ALPACA_LIVE_FEED: oneOf(["iex", "sip"]).default("iex"),
  LIVE_TRADING_CONFIRM: string().optional(),

  SYMBOL: string().default("SPY"),
  /** 帳簿の最初の資金(USD)。 */
  CAPITAL_USD: number().default(100_000),
  /** 主の帳簿で売り(空売り)をするか。既定は買いだけ。 */
  MAIN_ALLOW_SHORT: oneOf(["true", "false"]).default("false"),
  RISK_DAILY_LOSS_PCT: number().default(0.01),
  RISK_MAX_DRAWDOWN_PCT: number().default(0.1),
  RISK_MAX_ORDERS_PER_DAY: number().default(20),

  /** ダッシュボードに登録できるメールアドレス。これ以外は登録できない。 */
  OWNER_EMAIL: string().optional(),
  /** 最初の登録のときに入力する合言葉。 */
  SETUP_CODE: string().optional(),
  /** コマンドから報告を送るときの合言葉。 */
  REPORT_TOKEN: string().optional(),
  /** 通知を送る先(Slack・Discord の Webhook)。 */
  NOTIFY_WEBHOOK_URL: url().optional(),
});
