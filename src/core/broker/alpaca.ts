/**
 * Alpaca につなぐ証券会社アダプタ。
 *
 * 注文番号(client_order_id)をこちらで決めて送るので、同じ注文が二重に受け付けられない。
 * 発注のあと少しだけ待って約定を確かめる(成行注文は取引時間中ならすぐ約定する)。
 */

import type { AlpacaClient, AlpacaFeed, AlpacaOrder } from "../alpaca/client";
import { AlpacaError } from "../alpaca/client";
import type { Broker, OrderRequest, OrderState, OrderStatus } from "./types";

const STATUS_MAP: Record<string, OrderStatus> = {
  filled: "filled",
  partially_filled: "partially_filled",
  canceled: "canceled",
  replaced: "canceled",
  expired: "expired",
  rejected: "rejected",
};

export function orderStateFromAlpaca(order: AlpacaOrder): OrderState {
  const sign = order.side === "sell" ? -1 : 1;
  const filled = Number(order.filled_qty) || 0;
  const price = order.filled_avg_price === null ? null : Number(order.filled_avg_price);
  const filledTs = order.filled_at ? Date.parse(order.filled_at) : null;
  return {
    clientOrderId: order.client_order_id,
    brokerOrderId: order.id,
    status: STATUS_MAP[order.status] ?? (filled > 0 ? "partially_filled" : "accepted"),
    qty: sign * (Number(order.qty) || 0),
    // 売りで約定が 0 のとき、−0 にならないようにする。
    filledQty: filled === 0 ? 0 : sign * filled,
    avgFillPrice: price !== null && Number.isFinite(price) ? price : null,
    commission: 0,
    filledTs: filledTs !== null && Number.isFinite(filledTs) ? filledTs : null,
    rejectReason: order.status === "rejected" ? "Alpaca が注文を拒否しました" : null,
  };
}

export interface AlpacaBrokerOptions {
  /** 発注のあと約定を確かめる回数と間隔。 */
  settlePolls?: number;
  settleDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** 指定すると、発注の直前にこの種類の気配を取って、スリッページの基準にする。未指定なら取らない。 */
  quoteFeed?: AlpacaFeed;
  /** 現在時刻(ミリ秒)。気配の古さを測る。未指定なら Date.now()。模擬の時刻で動かすときに渡す。 */
  now?: () => number;
}

/** 気配の幅が仲値のこの割合を超えたら、基準にしない。 */
const MAX_QUOTE_SPREAD_RATIO = 0.01;

/** 気配の時刻がこれ(ミリ秒)より古ければ、基準にしない。古い気配から発注までの値動きが混ざるため。 */
const MAX_QUOTE_AGE_MS = 10_000;

/** 時計のずれで気配の時刻が現在より先になるのを、この幅(ミリ秒)までは許す。 */
const MAX_QUOTE_LEAD_MS = 5000;

export class AlpacaBroker implements Broker {
  readonly kind = "alpaca";
  readonly reconcilable = true;
  private readonly settlePolls: number;
  private readonly settleDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly brokerIds = new Map<string, string>();
  private readonly quoteFeed: AlpacaFeed | undefined;
  private readonly now: () => number;

  constructor(
    private readonly client: AlpacaClient,
    options: AlpacaBrokerOptions = {},
  ) {
    this.quoteFeed = options.quoteFeed;
    this.now = options.now ?? (() => Date.now());
    this.settlePolls = options.settlePolls ?? 3;
    this.settleDelayMs = options.settleDelayMs ?? 400;
    this.sleep =
      options.sleep ??
      ((ms) =>
        new Promise((resolve) => {
          setTimeout(resolve, ms);
        }));
  }

  async referencePrice(symbol: string): Promise<number | null> {
    if (this.quoteFeed === undefined) {
      return null;
    }
    try {
      const quote = await this.client.getLatestQuote(symbol, this.quoteFeed);
      if (!quote) {
        return null;
      }
      const { bid, ask } = quote;
      // 時刻が欠けている・読めない、古すぎる、先すぎる気配は基準にしない。
      const quoteTs = Date.parse(quote.ts);
      if (!Number.isFinite(quoteTs)) {
        return null;
      }
      const age = this.now() - quoteTs;
      if (age > MAX_QUOTE_AGE_MS || -age > MAX_QUOTE_LEAD_MS) {
        return null;
      }
      if (!(bid > 0) || !(ask > 0) || ask < bid) {
        return null;
      }
      const mid = (bid + ask) / 2;
      if ((ask - bid) / mid > MAX_QUOTE_SPREAD_RATIO) {
        return null;
      }
      return mid;
    } catch {
      return null;
    }
  }

  async submit(order: OrderRequest): Promise<OrderState> {
    if (!Number.isInteger(order.qty) || order.qty === 0) {
      throw new AlpacaError("成行注文の株数は0以外の整数にしてください", false);
    }
    let accepted: AlpacaOrder;
    try {
      accepted = await this.client.submitMarketOrder({
        symbol: order.symbol,
        qty: Math.abs(order.qty),
        side: order.qty > 0 ? "buy" : "sell",
        clientOrderId: order.clientOrderId,
      });
    } catch (error) {
      // 同じ注文番号がすでにあるなら、前の発注が受け付けられていた。その注文を返す。
      if (error instanceof AlpacaError && error.status === 422) {
        const existing = await this.client.getOrderByClientId(order.clientOrderId);
        if (existing) {
          return this.remember(existing);
        }
      }
      throw error;
    }
    let state = this.remember(accepted);
    for (let i = 0; i < this.settlePolls && state.status === "accepted"; i++) {
      await this.sleep(this.settleDelayMs);
      try {
        state = (await this.getOrder(order.clientOrderId)) ?? state;
      } catch {
        break;
      }
    }
    return state;
  }

  async getOrder(clientOrderId: string): Promise<OrderState | null> {
    const order = await this.client.getOrderByClientId(clientOrderId);
    return order ? this.remember(order) : null;
  }

  async cancel(clientOrderId: string): Promise<void> {
    let brokerId = this.brokerIds.get(clientOrderId);
    if (!brokerId) {
      const order = await this.client.getOrderByClientId(clientOrderId);
      if (!order) {
        return;
      }
      brokerId = order.id;
    }
    await this.client.cancelOrder(brokerId);
  }

  async position(symbol: string): Promise<number> {
    const position = await this.client.getPosition(symbol);
    if (!position) {
      return 0;
    }
    const qty = Number(position.qty);
    if (!Number.isFinite(qty)) {
      throw new AlpacaError("建玉の株数を読み取れませんでした", true);
    }
    // qty は売り建てのとき負で返るが、念のため side でも向きを確かめる。
    return position.side === "short" ? -Math.abs(qty) : Math.abs(qty);
  }

  private remember(order: AlpacaOrder): OrderState {
    this.brokerIds.set(order.client_order_id, order.id);
    return orderStateFromAlpaca(order);
  }
}
