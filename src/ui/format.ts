export const usd = (value: number, digits = 2): string => {
  const sign = value < 0 ? "−" : "";
  return `${sign}$${Math.abs(value).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
};

export const signedUsd = (value: number): string => {
  if (Math.abs(value) < 0.005) {
    return "$0.00";
  }
  return `${value > 0 ? "+" : "−"}$${Math.abs(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

export const pct = (value: number, digits = 2): string =>
  Number.isFinite(value) ? `${(value * 100).toFixed(digits)}%` : "—";

export const signedPct = (value: number, digits = 2): string =>
  Number.isFinite(value)
    ? `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value * 100).toFixed(digits)}%`
    : "—";

export const num = (value: number | null | undefined, digits = 2): string =>
  value === null || value === undefined || !Number.isFinite(value) ? "—" : value.toFixed(digits);

export const signClass = (value: number): string => (value > 0 ? "pos" : value < 0 ? "neg" : "");

const nyTime = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "America/New_York",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const jstTime = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const jstDateTime = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** ニューヨーク時間の時:分。 */
export const ny = (ts: number): string => nyTime.format(ts);
/** 日本時間の時:分。 */
export const jst = (ts: number): string => jstTime.format(ts);
export const jstFull = (ts: number): string => jstDateTime.format(ts);

export const isoDay = (day: number): string =>
  `${Math.floor(day / 10_000)}-${String(Math.floor(day / 100) % 100).padStart(2, "0")}-${String(day % 100).padStart(2, "0")}`;

const REASONS: Record<string, string> = {
  target: "戦略の判断",
  close: "引けの決済",
  risk: "リスクによる決済",
  data_gap: "足の欠けによる決済",
  manual_flatten: "手動の全決済",
  paused: "新規停止中の手仕舞い",
  daily_loss_limit: "1日の損失の上限",
  max_drawdown: "最大下落の上限",
  max_orders_per_day: "1日の注文数の上限",
  kill_switch: "緊急停止",
  consecutive_errors: "発注エラーの連続",
  position_mismatch: "証券会社との建玉の不一致",
  unflat_at_close: "引けの決済の漏れ",
  missing_open: "寄り付きの足なし",
  order_error: "発注のエラー",
  stale_order: "約定しない注文の取消",
  stale_data: "足の配信の途絶",
  catch_up: "途中からの起動(今日は建てない)",
  feed_divergence: "確定した足との判断の食い違い",
  calendar_mismatch: "カレンダーの食い違い",
  calendar_unavailable: "カレンダーを取得できない",
  prepare_failed: "準備の失敗",
  bars_unavailable: "足を取得できない",
  reconcile_failed: "突き合わせの失敗",
  carried_position: "持ち越しの建玉",
  day_not_finished: "前日の締め漏れ",
  live_locked: "実弾は未解禁",
  tick_error: "処理中のエラー",
};
export const reasonLabel = (key: unknown): string => REASONS[String(key)] ?? String(key);

const BOOKS: Record<string, string> = { main: "主", shadow: "影", system: "全体" };
export const bookLabel = (book: string): string => BOOKS[book] ?? book;

export interface EventLine {
  ts: number;
  text: string;
  tone: "normal" | "bad";
}

/** 記録の1行を、人が読める文にする。 */
export function describeEvent(record: {
  kind: string;
  ts: number;
  book: string;
  fields: Record<string, unknown>;
}): EventLine | null {
  const f = record.fields;
  const book = bookLabel(record.book);
  const base = { ts: record.ts, tone: "normal" as const };
  switch (record.kind) {
    case "fill": {
      const qty = Number(f.qty);
      return {
        ...base,
        text: `${book}: ${qty > 0 ? "買い" : "売り"} ${Math.abs(qty)}株を $${Number(f.price).toFixed(2)} で約定(${reasonLabel(f.reason)})`,
      };
    }
    case "risk":
      return {
        ts: record.ts,
        tone: "bad",
        text: `${book}: ${reasonLabel(f.reason)}に当たりました`,
      };
    case "incident":
      return {
        ts: record.ts,
        tone: "bad",
        text: `${book}: ${reasonLabel(f.type)}${f.message ? `(${String(f.message)})` : ""}`,
      };
    case "control": {
      const labels: Record<string, string> = {
        pause: "新規を停止",
        resume: "新規を再開",
        flatten: "全決済",
        kill: "緊急停止",
        reset_stop: "停止を解除",
        begin_close: "引けの決済を開始",
        prepared: "準備が完了",
        skip_day: `今日は売買しない(${String(f.reason ?? "")})`,
        reconciled: "確定した足と突き合わせ、判断は一致",
      };
      return { ...base, text: `${book}: ${labels[String(f.action)] ?? String(f.action)}` };
    }
    case "day_end":
      return {
        ...base,
        text: `${book}: 1日を締めました。損益 ${signedUsd(Number(f.pnl))}、注文 ${String(f.nOrders)} 件`,
      };
    case "order_update":
      return { ...base, text: `${book}: 注文 ${String(f.status)}` };
    default:
      return null;
  }
}
