import type { Bar } from "../bars";

export type OrderStatus =
  | "accepted"
  | "partially_filled"
  | "filled"
  | "canceled"
  | "rejected"
  | "expired";

export const TERMINAL_STATUSES: ReadonlySet<OrderStatus> = new Set([
  "filled",
  "canceled",
  "rejected",
  "expired",
]);

export interface OrderRequest {
  /** 発注する側が決める注文番号。同じ番号の注文は証券会社が二重に受け付けない。 */
  clientOrderId: string;
  symbol: string;
  /** 符号付きの株数。正が買い、負が売り。 */
  qty: number;
  reason: string;
  ts: number;
  /**
   * true なら今の価格ですぐ約定させる(引けの決済など)。
   * false なら次の足の始値で約定する想定の成行注文。実際の証券会社ではどちらも成行注文になる。
   */
  immediate: boolean;
}

export interface OrderState {
  clientOrderId: string;
  brokerOrderId: string | null;
  status: OrderStatus;
  /** 符号付きの注文株数。 */
  qty: number;
  /** 符号付きの約定済み株数。 */
  filledQty: number;
  avgFillPrice: number | null;
  /** これまでの約定にかかった手数料の合計。 */
  commission: number;
  /** 最後に約定した時刻。 */
  filledTs: number | null;
  rejectReason: string | null;
}

/** 証券会社とのつなぎ口。シミュレーションと実際の証券会社で同じ形にする。 */
export interface Broker {
  readonly kind: string;
  /** シミュレーション用。新しい足を知らせ、始値で約定する注文を約定させる。 */
  onBar?(bar: Bar): void;
  submit(order: OrderRequest): Promise<OrderState>;
  /** 注文番号で状態を調べる。受け付けられていなければ null。 */
  getOrder(clientOrderId: string): Promise<OrderState | null>;
  cancel(clientOrderId: string): Promise<void>;
  /** 証券会社が持っている建玉(符号付きの株数)。 */
  position(symbol: string): Promise<number>;
  /** 発注の直前の基準の価格(気配の仲値)。取れなければ null。スリッページの基準に使う。 */
  referencePrice?(symbol: string): Promise<number | null>;
  /** 照合が必要な証券会社か。シミュレーションでは false。 */
  readonly reconcilable: boolean;
}

export class BrokerError extends Error {
  constructor(
    message: string,
    /** 証券会社が注文を受け取っていないことが確実なら false。分からなければ true。 */
    readonly uncertain: boolean,
    readonly status?: number,
  ) {
    super(message);
    this.name = "BrokerError";
  }
}
