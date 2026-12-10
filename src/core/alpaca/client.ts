/**
 * Alpaca の REST API。Workers と Node.js の両方で動くように fetch だけを使う。
 *
 * 鍵は引数で受け取るか、通信の途中で付けられる前提(鍵なし)で使う。ログには書かない。
 * GET は一時的な失敗で数回やり直す。発注(POST)は自動ではやり直さない。
 */

import { BrokerError } from "../broker/types";

export const ALPACA_PAPER_URL = "https://paper-api.alpaca.markets";
export const ALPACA_LIVE_URL = "https://api.alpaca.markets";
export const ALPACA_DATA_URL = "https://data.alpaca.markets";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface AlpacaClientOptions {
  keyId?: string;
  secretKey?: string;
  tradingUrl?: string;
  dataUrl?: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
  timeoutMs?: number;
}

export class AlpacaError extends BrokerError {
  constructor(
    message: string,
    uncertain: boolean,
    status?: number,
    readonly code?: number,
  ) {
    super(message, uncertain, status);
    this.name = "AlpacaError";
  }
}

export interface AlpacaClock {
  timestamp: string;
  is_open: boolean;
  next_open: string;
  next_close: string;
}

export interface AlpacaCalendarDay {
  date: string;
  open: string;
  close: string;
}

export interface AlpacaAccount {
  status: string;
  cash: string;
  equity: string;
  buying_power: string;
  trading_blocked: boolean;
  account_blocked: boolean;
  shorting_enabled: boolean;
  [key: string]: unknown;
}

export interface AlpacaOrder {
  id: string;
  client_order_id: string;
  symbol: string;
  qty: string | null;
  filled_qty: string;
  filled_avg_price: string | null;
  side: "buy" | "sell";
  type: string;
  time_in_force: string;
  status: string;
  filled_at: string | null;
  submitted_at?: string | null;
  [key: string]: unknown;
}

export interface AlpacaPosition {
  symbol: string;
  qty: string;
  side: "long" | "short";
  avg_entry_price: string;
  [key: string]: unknown;
}

export interface AlpacaBar {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export type AlpacaFeed = "sip" | "iex" | "delayed_sip";

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export class AlpacaClient {
  readonly tradingUrl: string;
  readonly dataUrl: string;
  private readonly headers: Record<string, string>;
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxAttempts: number;
  private readonly timeoutMs: number;

  constructor(options: AlpacaClientOptions = {}) {
    this.tradingUrl = (options.tradingUrl ?? ALPACA_PAPER_URL).replace(/\/$/, "");
    this.dataUrl = (options.dataUrl ?? ALPACA_DATA_URL).replace(/\/$/, "");
    this.headers = { accept: "application/json" };
    if (options.keyId && options.secretKey) {
      this.headers["APCA-API-KEY-ID"] = options.keyId;
      this.headers["APCA-API-SECRET-KEY"] = options.secretKey;
    }
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.sleep = options.sleep ?? defaultSleep;
    this.maxAttempts = options.maxAttempts ?? 4;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  get isPaper(): boolean {
    return this.tradingUrl !== ALPACA_LIVE_URL;
  }

  getClock(): Promise<AlpacaClock> {
    return this.get<AlpacaClock>(`${this.tradingUrl}/v2/clock`);
  }

  getCalendar(start: string, end: string): Promise<Array<AlpacaCalendarDay>> {
    const query = new URLSearchParams({ start, end });
    return this.get<Array<AlpacaCalendarDay>>(`${this.tradingUrl}/v2/calendar?${query}`);
  }

  getAccount(): Promise<AlpacaAccount> {
    return this.get<AlpacaAccount>(`${this.tradingUrl}/v2/account`);
  }

  /** 成行注文を出す。応答が途切れたときは uncertain=true の例外になる。 */
  async submitMarketOrder(order: {
    symbol: string;
    qty: number;
    side: "buy" | "sell";
    clientOrderId: string;
  }): Promise<AlpacaOrder> {
    const body = JSON.stringify({
      symbol: order.symbol,
      qty: String(order.qty),
      side: order.side,
      type: "market",
      time_in_force: "day",
      client_order_id: order.clientOrderId,
    });
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.tradingUrl}/v2/orders`, {
        method: "POST",
        headers: { ...this.headers, "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new AlpacaError(`発注の通信に失敗しました: ${describe(error)}`, true);
    }
    if (response.ok) {
      return await response.json<AlpacaOrder>();
    }
    const { message, code } = await readError(response);
    // 5xx は受け付けられたか分からない。4xx は受け付けられていない。
    throw new AlpacaError(
      `発注が受け付けられませんでした(HTTP ${response.status}): ${message}`,
      response.status >= 500,
      response.status,
      code,
    );
  }

  async getOrderByClientId(clientOrderId: string): Promise<AlpacaOrder | null> {
    const query = new URLSearchParams({ client_order_id: clientOrderId });
    return this.getOrNull<AlpacaOrder>(`${this.tradingUrl}/v2/orders:by_client_order_id?${query}`);
  }

  async cancelOrder(orderId: string): Promise<void> {
    let response: Response;
    try {
      response = await this.fetchImpl(
        `${this.tradingUrl}/v2/orders/${encodeURIComponent(orderId)}`,
        { method: "DELETE", headers: this.headers, signal: AbortSignal.timeout(this.timeoutMs) },
      );
    } catch (error) {
      throw new AlpacaError(`取消の通信に失敗しました: ${describe(error)}`, true);
    }
    // 404 と 422 は、すでに約定・取消済みで取り消せない場合。
    if (response.ok || response.status === 404 || response.status === 422) {
      return;
    }
    const { message } = await readError(response);
    throw new AlpacaError(`取消に失敗しました(HTTP ${response.status}): ${message}`, true);
  }

  getPosition(symbol: string): Promise<AlpacaPosition | null> {
    return this.getOrNull<AlpacaPosition>(
      `${this.tradingUrl}/v2/positions/${encodeURIComponent(symbol)}`,
    );
  }

  /**
   * 1分足を取得する。start と end は UTC の ISO 8601。
   * maxBars は取得する総本数の上限で、正の整数を指定する。省略時は全ページを取得する。
   * limit は1ページの上限。省略時は10,000本と maxBars のうち小さい方を使う。
   * 両方を省略した場合、1ページの上限は10,000本になる。
   */
  async getBars(options: {
    symbol: string;
    start: string;
    end: string;
    feed: AlpacaFeed;
    adjustment?: "raw" | "split" | "dividend" | "all";
    limit?: number;
    maxBars?: number;
  }): Promise<Array<AlpacaBar>> {
    const { maxBars } = options;
    if (maxBars !== undefined && (!Number.isInteger(maxBars) || maxBars <= 0)) {
      throw new RangeError("maxBars には正の整数を指定してください");
    }
    const params = new URLSearchParams({
      timeframe: "1Min",
      start: options.start,
      end: options.end,
      feed: options.feed,
      adjustment: options.adjustment ?? "all",
      limit: String(options.limit ?? Math.min(10_000, maxBars ?? 10_000)),
      sort: "asc",
    });
    const endpoint = `${this.dataUrl}/v2/stocks/${encodeURIComponent(options.symbol)}/bars`;
    const bars: Array<AlpacaBar> = [];
    const seen = new Set<string>();
    for (;;) {
      const page = await this.get<{
        bars?: Array<AlpacaBar> | null;
        next_page_token?: string | null;
      }>(`${endpoint}?${params}`);
      if (page.bars !== undefined && page.bars !== null && !Array.isArray(page.bars)) {
        throw new AlpacaError("Alpaca の足データを読み取れませんでした", false);
      }
      for (const bar of page.bars ?? []) {
        if (typeof bar?.t !== "string" || ![bar.o, bar.h, bar.l, bar.c, bar.v].every(isNumber)) {
          throw new AlpacaError("Alpaca の足データを読み取れませんでした", false);
        }
        bars.push(bar);
      }
      if (maxBars !== undefined && bars.length >= maxBars) {
        return bars.slice(0, maxBars);
      }
      const token = page.next_page_token;
      if (!token) {
        return bars;
      }
      if (seen.has(token)) {
        throw new AlpacaError("Alpaca のページトークンが重複しています", false);
      }
      seen.add(token);
      params.set("page_token", token);
    }
  }

  /** 最新の気配(買い気配・売り気配)を取る。取れない・読めないときは null。 */
  async getLatestQuote(
    symbol: string,
    feed: AlpacaFeed,
  ): Promise<{ bid: number; ask: number; ts: string } | null> {
    const response = await this.getOrNull<{
      quote?: { t?: unknown; bp?: unknown; ap?: unknown } | null;
    }>(`${this.dataUrl}/v2/stocks/${encodeURIComponent(symbol)}/quotes/latest?feed=${feed}`, {
      // 気配は測るためだけなので、発注を遅らせないよう再試行しない。
      maxAttempts: 1,
    });
    const quote = response?.quote;
    if (!quote || !isNumber(quote.bp) || !isNumber(quote.ap)) {
      return null;
    }
    return { bid: quote.bp, ask: quote.ap, ts: typeof quote.t === "string" ? quote.t : "" };
  }

  private async getOrNull<T>(url: string, options?: { maxAttempts?: number }): Promise<T | null> {
    try {
      return await this.get<T>(url, options);
    } catch (error) {
      if (error instanceof AlpacaError && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  private async get<T>(url: string, options?: { maxAttempts?: number }): Promise<T> {
    const maxAttempts = options?.maxAttempts ?? this.maxAttempts;
    let lastStatus: number | undefined;
    let lastMessage = "";
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let response: Response | null = null;
      try {
        response = await this.fetchImpl(url, {
          headers: this.headers,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (error) {
        lastStatus = undefined;
        lastMessage = describe(error);
      }
      if (response) {
        if (response.ok) {
          try {
            return (await response.json()) as T;
          } catch {
            throw new AlpacaError("Alpaca の応答を読み取れませんでした", true, response.status);
          }
        }
        lastStatus = response.status;
        if (response.status === 401 || response.status === 403) {
          throw new AlpacaError("Alpaca の鍵が無効か、権限がありません", false, response.status);
        }
        const retryable = response.status === 429 || response.status >= 500;
        const { message, code } = await readError(response);
        lastMessage = message;
        if (!retryable) {
          throw new AlpacaError(
            `Alpaca の取得に失敗しました(HTTP ${response.status}): ${message}`,
            false,
            response.status,
            code,
          );
        }
        if (attempt < maxAttempts) {
          await this.sleep(retryDelayMs(response.headers.get("retry-after"), attempt));
          continue;
        }
      } else if (attempt < maxAttempts) {
        await this.sleep(retryDelayMs(null, attempt));
      }
    }
    throw new AlpacaError(
      lastStatus === undefined
        ? `Alpaca との通信に失敗しました: ${lastMessage}`
        : `Alpaca の取得に失敗しました(HTTP ${lastStatus}): ${lastMessage}`,
      true,
      lastStatus,
    );
  }
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && !Number.isNaN(value);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function retryDelayMs(retryAfter: string | null, attempt: number): number {
  const seconds = retryAfter === null ? Number.NaN : Number(retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds, 30) * 1000;
  }
  return Math.min(2 ** attempt, 16) * 250;
}

async function readError(response: Response): Promise<{ message: string; code?: number }> {
  try {
    const text = await response.text();
    try {
      const body = JSON.parse(text) as { message?: unknown; code?: unknown };
      return {
        message: typeof body.message === "string" ? body.message : text.slice(0, 200),
        code: typeof body.code === "number" ? body.code : undefined,
      };
    } catch {
      return { message: text.slice(0, 200) };
    }
  } catch {
    return { message: "" };
  }
}
