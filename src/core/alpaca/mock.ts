/**
 * Alpaca の API のモック。テストと、口座なしで全体の流れを確かめるデモに使う。
 *
 * fetch の代わりに handle を渡して使う。実際の Alpaca と同じく、
 * - 同じ注文番号(client_order_id)の注文は二重に受け付けない
 * - 1つの注文で建玉の向きを反転できない
 * - 取引時間外の成行注文は約定しない
 * 足は barSource から返し、「今」より前に確定した足だけを見せる。
 */

import type { Bar } from "../bars";
import { isTradingDay, nextTradingDay } from "../calendar";
import {
  MINUTE_MS,
  dayKeyToIso,
  isoToDayKey,
  lastMinute,
  nyDayAndMinute,
  sessionCloseUtcMs,
  sessionOpenUtcMs,
  sessionPosition,
} from "../time";
import type { DayKey } from "../time";
import type { AlpacaOrder } from "./client";

export interface MockAlpacaOptions {
  now: () => number;
  /** [startMs, endMs) の足を時刻順に返す。 */
  barSource: (symbol: string, startMs: number, endMs: number) => Array<Bar>;
  cash?: number;
  /** 約定を不利にずらす幅(USD)。 */
  halfSpread?: number;
  /** 発注から約定までの時間。0 なら発注の応答で約定済みになる。 */
  fillDelayMs?: number;
  /** 鍵のヘッダーを確かめるなら指定する。 */
  expectKeyId?: string;
}

export interface MockAlpacaSnapshot {
  cash: number;
  positions: Record<string, number>;
  orders: Array<AlpacaOrder & { _submittedMs: number; _signedQty: number }>;
  seq: number;
}

interface Failure {
  match: (method: string, path: string) => boolean;
  status: number | "network";
  times: number;
}

type MockOrder = AlpacaOrder & { _submittedMs: number; _signedQty: number };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

export class MockAlpaca {
  private cash: number;
  private positions = new Map<string, number>();
  private orders: Array<MockOrder> = [];
  private seq = 0;
  private failures: Array<Failure> = [];
  /** 受け取ったリクエストの記録(テスト用)。 */
  readonly requests: Array<{ method: string; path: string; body: unknown }> = [];

  constructor(private readonly options: MockAlpacaOptions) {
    this.cash = options.cash ?? 100_000;
  }

  /** 次の何回かのリクエストを失敗させる(テスト用)。 */
  failNext(
    match: (method: string, path: string) => boolean,
    status: number | "network",
    times = 1,
  ): void {
    this.failures.push({ match, status, times });
  }

  /** 証券会社の側だけで建玉を変える(不一致のテスト用)。 */
  forcePosition(symbol: string, qty: number): void {
    this.positions.set(symbol, qty);
  }

  positionOf(symbol: string): number {
    return this.positions.get(symbol) ?? 0;
  }

  readonly fetch = (input: string, init?: RequestInit): Promise<Response> =>
    this.handle(new Request(input, init));

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();
    let body: unknown = null;
    if (method === "POST") {
      try {
        body = await request.json();
      } catch {
        return json(400, { code: 40_010_000, message: "request body format is invalid" });
      }
    }
    this.requests.push({ method, path, body });
    const failure = this.failures.find((f) => f.times > 0 && f.match(method, path));
    if (failure) {
      failure.times--;
      if (failure.status === "network") {
        throw new TypeError("fetch failed (mock)");
      }
      return json(failure.status, { message: "mock failure" });
    }
    if (
      this.options.expectKeyId !== undefined &&
      request.headers.get("APCA-API-KEY-ID") !== this.options.expectKeyId
    ) {
      return json(401, { code: 40_110_000, message: "request is not authorized" });
    }
    this.settle();

    if (method === "GET" && path === "/v2/clock") {
      return json(200, this.clock());
    }
    if (method === "GET" && path === "/v2/calendar") {
      return json(200, this.calendar(url.searchParams.get("start"), url.searchParams.get("end")));
    }
    if (method === "GET" && path === "/v2/account") {
      return json(200, {
        status: "ACTIVE",
        cash: String(this.cash),
        equity: String(this.equity()),
        buying_power: String(Math.max(0, this.cash) * 2),
        trading_blocked: false,
        account_blocked: false,
        shorting_enabled: true,
      });
    }
    if (method === "POST" && path === "/v2/orders") {
      return this.submit(body);
    }
    if (method === "GET" && path === "/v2/orders:by_client_order_id") {
      const id = url.searchParams.get("client_order_id");
      const order = this.orders.find((o) => o.client_order_id === id);
      return order
        ? json(200, publicOrder(order))
        : json(404, { code: 40_410_000, message: "order not found" });
    }
    const orderMatch = /^\/v2\/orders\/([^/]+)$/.exec(path);
    if (orderMatch) {
      const order = this.orders.find((o) => o.id === decodeURIComponent(orderMatch[1]!));
      if (!order) {
        return json(404, { code: 40_410_000, message: "order not found" });
      }
      if (method === "GET") {
        return json(200, publicOrder(order));
      }
      if (method === "DELETE") {
        if (order.status !== "new" && order.status !== "accepted") {
          return json(422, { code: 42_210_000, message: "order is not cancelable" });
        }
        order.status = "canceled";
        return new Response(null, { status: 204 });
      }
    }
    const positionMatch = /^\/v2\/positions\/([^/]+)$/.exec(path);
    if (method === "GET" && positionMatch) {
      const symbol = decodeURIComponent(positionMatch[1]!);
      const qty = this.positionOf(symbol);
      if (!qty) {
        return json(404, { code: 40_410_000, message: "position does not exist" });
      }
      return json(200, {
        symbol,
        qty: String(qty),
        side: qty > 0 ? "long" : "short",
        avg_entry_price: "0",
      });
    }
    const quoteMatch = /^\/v2\/stocks\/([^/]+)\/quotes\/latest$/.exec(path);
    if (method === "GET" && quoteMatch) {
      const symbol = decodeURIComponent(quoteMatch[1]!);
      const now = this.options.now();
      const price = this.priceAt(symbol, now);
      if (price === null) {
        return json(404, { code: 40_410_000, message: "quote not found" });
      }
      const half = this.options.halfSpread ?? 0;
      return json(200, {
        symbol,
        quote: { t: new Date(now).toISOString(), bp: price - half, ap: price + half, bs: 100, as: 100 },
      });
    }
    const barsMatch = /^\/v2\/stocks\/([^/]+)\/bars$/.exec(path);
    if (method === "GET" && barsMatch) {
      return this.bars(decodeURIComponent(barsMatch[1]!), url.searchParams);
    }
    return json(404, { message: `mock: ${method} ${path} は未対応です` });
  }

  private clock() {
    const now = this.options.now();
    const { day } = nyDayAndMinute(now);
    const open = isTradingDay(day) && now >= sessionOpenUtcMs(day) && now < sessionCloseUtcMs(day);
    let nextOpenDay: DayKey = day;
    if (!isTradingDay(day) || now >= sessionOpenUtcMs(day)) {
      nextOpenDay = nextTradingDay(day);
    }
    let nextCloseDay: DayKey = day;
    if (!isTradingDay(day) || now >= sessionCloseUtcMs(day)) {
      nextCloseDay = nextTradingDay(day);
    }
    return {
      timestamp: new Date(now).toISOString(),
      is_open: open,
      next_open: new Date(sessionOpenUtcMs(nextOpenDay)).toISOString(),
      next_close: new Date(sessionCloseUtcMs(nextCloseDay)).toISOString(),
    };
  }

  private calendar(start: string | null, end: string | null) {
    const { day: today } = nyDayAndMinute(this.options.now());
    const from = start ? isoToDayKey(start.slice(0, 10)) : today;
    const to = end ? isoToDayKey(end.slice(0, 10)) : from;
    const days = [];
    for (let day = from; day <= to; day = nextDayKey(day)) {
      if (!isTradingDay(day)) {
        continue;
      }
      const closeMinute = 9 * 60 + 30 + lastMinute(day) + 1;
      days.push({
        date: dayKeyToIso(day),
        open: "09:30",
        close: `${String(Math.floor(closeMinute / 60)).padStart(2, "0")}:${String(closeMinute % 60).padStart(2, "0")}`,
      });
    }
    return days;
  }

  private submit(body: unknown): Response {
    const input = (body ?? {}) as Record<string, unknown>;
    const qty = Number(input.qty);
    const symbol = String(input.symbol ?? "");
    const side = input.side;
    const clientOrderId = String(input.client_order_id ?? "");
    if (!symbol || !Number.isInteger(qty) || qty <= 0 || (side !== "buy" && side !== "sell")) {
      return json(422, { code: 42_210_000, message: "invalid order parameters" });
    }
    if (input.type !== "market" || input.time_in_force !== "day") {
      return json(422, { code: 42_210_000, message: "mock supports market/day orders only" });
    }
    if (!clientOrderId || this.orders.some((o) => o.client_order_id === clientOrderId)) {
      return json(422, { code: 40_010_001, message: "client_order_id must be unique" });
    }
    const signed = side === "buy" ? qty : -qty;
    const held = this.positionOf(symbol);
    if (held !== 0 && Math.sign(signed) !== Math.sign(held) && Math.abs(signed) > Math.abs(held)) {
      return json(403, {
        code: 40_310_000,
        message: `insufficient qty available for order (requested: ${qty}, available: ${Math.abs(held)})`,
      });
    }
    const now = this.options.now();
    const order: MockOrder = {
      id: `mock-${++this.seq}`,
      client_order_id: clientOrderId,
      symbol,
      qty: String(qty),
      filled_qty: "0",
      filled_avg_price: null,
      side,
      type: "market",
      time_in_force: "day",
      status: "new",
      filled_at: null,
      submitted_at: new Date(now).toISOString(),
      _submittedMs: now,
      _signedQty: signed,
    };
    this.orders.push(order);
    this.settle();
    return json(200, publicOrder(order));
  }

  /** 約定の時刻に達した注文を約定させる。 */
  private settle(): void {
    const now = this.options.now();
    for (const order of this.orders) {
      if (order.status !== "new") {
        continue;
      }
      if (now < order._submittedMs + (this.options.fillDelayMs ?? 0)) {
        continue;
      }
      const price = this.priceAt(order.symbol, now);
      if (price === null) {
        continue;
      }
      const direction = order._signedQty > 0 ? 1 : -1;
      const fillPrice = price + direction * (this.options.halfSpread ?? 0);
      order.status = "filled";
      order.filled_qty = order.qty!;
      order.filled_avg_price = String(fillPrice);
      order.filled_at = new Date(now).toISOString();
      this.positions.set(order.symbol, this.positionOf(order.symbol) + order._signedQty);
      this.cash -= order._signedQty * fillPrice;
    }
  }

  /** 取引時間中の今の価格。作りかけの足の始値、なければ直前の終値。 */
  private priceAt(symbol: string, now: number): number | null {
    if (!sessionPosition(now)) {
      return null;
    }
    const minuteStart = Math.floor(now / MINUTE_MS) * MINUTE_MS;
    const current = this.options.barSource(symbol, minuteStart, minuteStart + MINUTE_MS);
    if (current.length) {
      return current[0]!.open;
    }
    const { day } = nyDayAndMinute(now);
    const earlier = this.options.barSource(symbol, sessionOpenUtcMs(day), minuteStart);
    return earlier.length ? earlier.at(-1)!.close : null;
  }

  private equity(): number {
    let equity = this.cash;
    const now = this.options.now();
    for (const [symbol, qty] of this.positions) {
      if (!qty) {
        continue;
      }
      const minuteStart = Math.floor(now / MINUTE_MS) * MINUTE_MS;
      const bars = this.options.barSource(symbol, minuteStart - 7 * 86_400_000, minuteStart);
      if (bars.length) {
        equity += qty * bars.at(-1)!.close;
      }
    }
    return equity;
  }

  private bars(symbol: string, params: URLSearchParams): Response {
    const start = Date.parse(params.get("start") ?? "");
    const end = Date.parse(params.get("end") ?? "");
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      return json(400, { message: "invalid start or end" });
    }
    if (params.get("timeframe") !== "1Min") {
      return json(400, { message: "mock: 1Min only" });
    }
    const now = this.options.now();
    const limit = Math.min(Number(params.get("limit") ?? 1000) || 1000, 10_000);
    const offset = Number(params.get("page_token") ?? 0) || 0;
    // 確定した足(終わりの時刻が今以前)だけを返す。
    const all = this.options
      .barSource(symbol, start, Math.min(end + 1, now))
      .filter((bar) => bar.ts >= start && bar.ts <= end && bar.ts + MINUTE_MS <= now);
    const page = all.slice(offset, offset + limit);
    return json(200, {
      bars: page.map((bar) => ({
        t: new Date(bar.ts).toISOString().replace(".000Z", "Z"),
        o: bar.open,
        h: bar.high,
        l: bar.low,
        c: bar.close,
        v: bar.volume,
        n: 1,
        vw: bar.close,
      })),
      symbol,
      next_page_token: offset + limit < all.length ? String(offset + limit) : null,
    });
  }

  snapshot(): MockAlpacaSnapshot {
    return {
      cash: this.cash,
      positions: Object.fromEntries(this.positions),
      // 持ち越さないので、直近の注文だけ残せば足りる。
      orders: this.orders.slice(-100).map((order) => ({ ...order })),
      seq: this.seq,
    };
  }

  restore(snapshot: MockAlpacaSnapshot): void {
    this.cash = snapshot.cash;
    this.positions = new Map(Object.entries(snapshot.positions));
    this.orders = snapshot.orders.map((order) => ({ ...order }));
    this.seq = snapshot.seq;
  }
}

function publicOrder(order: MockOrder): AlpacaOrder {
  const { _submittedMs: _a, _signedQty: _b, ...rest } = order;
  return rest;
}

function nextDayKey(day: DayKey): DayKey {
  const date = new Date(
    Date.UTC(Math.floor(day / 10_000), (Math.floor(day / 100) % 100) - 1, day % 100) + 86_400_000,
  );
  return date.getUTCFullYear() * 10_000 + (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
}
