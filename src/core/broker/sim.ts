/**
 * 約定のシミュレーション。
 * 成行注文は次の足の始値で、immediate の注文は直近の足の終値で、全数量が一度に約定する。
 * スリッページは約定を不利な向きにずらす。
 */

import type { Bar } from "../bars";
import { commissionFor } from "../cost";
import type { CostModel } from "../cost";
import type { Broker, OrderRequest, OrderState } from "./types";

export interface SimBrokerSnapshot {
  position: number;
  lastClose: number | null;
  lastTs: number | null;
  pending: Array<OrderRequest>;
  orders: Array<OrderState>;
}

export class SimBroker implements Broker {
  readonly kind = "sim";
  readonly reconcilable = false;
  private positionQty = 0;
  private lastClose: number | null = null;
  private lastTs: number | null = null;
  private pending: Array<OrderRequest> = [];
  private orders = new Map<string, OrderState>();

  constructor(private readonly cost: CostModel) {}

  onBar(bar: Bar): void {
    const pending = this.pending;
    this.pending = [];
    for (const order of pending) {
      this.fill(order, bar.ts, bar.open);
    }
    this.lastClose = bar.close;
    this.lastTs = bar.ts;
  }

  async submit(order: OrderRequest): Promise<OrderState> {
    if (!Number.isInteger(order.qty) || order.qty === 0) {
      throw new Error("成行注文の株数は0以外の整数にしてください");
    }
    const existing = this.orders.get(order.clientOrderId);
    if (existing) {
      return existing;
    }
    const state: OrderState = {
      clientOrderId: order.clientOrderId,
      brokerOrderId: `sim-${this.orders.size + 1}`,
      status: "accepted",
      qty: order.qty,
      filledQty: 0,
      avgFillPrice: null,
      commission: 0,
      filledTs: null,
      rejectReason: null,
    };
    this.orders.set(order.clientOrderId, state);
    if (order.immediate) {
      if (this.lastClose === null || this.lastTs === null) {
        state.status = "rejected";
        state.rejectReason = "価格がまだありません";
      } else {
        this.fill(order, this.lastTs, this.lastClose);
      }
    } else {
      this.pending.push(order);
    }
    return { ...state };
  }

  async getOrder(clientOrderId: string): Promise<OrderState | null> {
    const state = this.orders.get(clientOrderId);
    return state ? { ...state } : null;
  }

  async cancel(clientOrderId: string): Promise<void> {
    const index = this.pending.findIndex((order) => order.clientOrderId === clientOrderId);
    if (index < 0) {
      return;
    }
    this.pending.splice(index, 1);
    const state = this.orders.get(clientOrderId);
    if (state) {
      state.status = "canceled";
    }
  }

  async position(): Promise<number> {
    return this.positionQty;
  }

  private fill(order: OrderRequest, ts: number, rawPrice: number): void {
    const state = this.orders.get(order.clientOrderId)!;
    const direction = order.qty > 0 ? 1 : -1;
    state.status = "filled";
    state.filledQty = order.qty;
    state.avgFillPrice = rawPrice + direction * this.cost.slippagePerShare;
    state.commission = commissionFor(this.cost, Math.abs(order.qty), rawPrice);
    state.filledTs = ts;
    this.positionQty += order.qty;
  }

  snapshot(): SimBrokerSnapshot {
    // 当日の注文だけ残せば足りる。持ち越さないので、建玉がなければ古い注文は捨てる。
    const orders = [...this.orders.values()].slice(-50);
    return {
      position: this.positionQty,
      lastClose: this.lastClose,
      lastTs: this.lastTs,
      pending: this.pending.map((order) => ({ ...order })),
      orders: orders.map((order) => ({ ...order })),
    };
  }

  restore(snapshot: SimBrokerSnapshot): void {
    this.positionQty = snapshot.position;
    this.lastClose = snapshot.lastClose;
    this.lastTs = snapshot.lastTs;
    this.pending = snapshot.pending.map((order) => ({ ...order }));
    this.orders = new Map(snapshot.orders.map((order) => [order.clientOrderId, { ...order }]));
  }
}
