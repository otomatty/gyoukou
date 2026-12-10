/**
 * 売買エンジン。検証の再生・仮想売買・実弾で同じコードを動かす。
 *
 * 足を1本ずつ受け取り、次の順で処理する。
 *   1. 欠けの検知(欠けたらその日は建てずに決済する)
 *   2. 注文の状態の取り込み(約定を帳簿に反映)
 *   3. 戦略の判断(目標の向き)
 *   4. 証券会社との建玉の照合
 *   5. リスクの判定
 *   6. 目標との差だけを発注(注文は同時に1つまで)
 *
 * 帳簿(現金と建玉)はエンジンが約定から自分で付ける。証券会社の建玉とは毎回照合し、
 * 合わないことが続いたら証券会社の値を正として止める。
 * 応答が途切れた発注は自動で再送せず、次の足で受付の有無を確かめる。
 */

import type { Bar } from "./bars";
import { BrokerError, TERMINAL_STATUSES } from "./broker/types";
import type { Broker, OrderState } from "./broker/types";
import { NULL_JOURNAL } from "./journal";
import type { Journal, JournalKind } from "./journal";
import { RiskManager } from "./risk";
import type { RiskEvent, RiskState } from "./risk";
import type { Strategy } from "./strategy/types";
import { dayKeyToIso, lastMinute, sessionPosition } from "./time";
import type { DayKey } from "./time";

export interface EngineConfig {
  /** 帳簿の名前。 */
  bookId: string;
  /**
   * 注文番号の先頭。省略時は bookId。
   * 状態を作り直したあとに同じ日の番号が重ならないよう、実運用ではランダムな値を混ぜる。
   */
  orderPrefix?: string;
  symbol: string;
  /** 帳簿の最初の資金(USD)。 */
  capital: number;
  /** 資金に対する建玉の倍率。 */
  leverage: number;
  /**
   * 足の再生用。その日の最後の足の終値で決済して1日を締める。
   * 実時間で動かすときは false にし、引けの前に beginClose、引けの後に finishDay を呼ぶ。
   */
  closeOnLastBar: boolean;
  /** 成行注文が何本の足のあいだ約定しなければ取り消すか。 */
  maxOrderAgeBars: number;
  /** 証券会社との建玉の不一致が何回続いたら止めるか。 */
  maxMismatches: number;
  /**
   * 買いから売り(または逆)へ移るとき、決済と新規建てを2つの注文に分ける。
   * Alpaca は1つの注文で建玉の向きを反転できないので、Alpaca では true にする。
   */
  splitReversals: boolean;
}

export const DEFAULT_ENGINE_CONFIG: Omit<EngineConfig, "bookId" | "symbol" | "capital"> = {
  leverage: 1,
  closeOnLastBar: true,
  maxOrderAgeBars: 2,
  maxMismatches: 2,
  splitReversals: false,
};

export interface OpenOrder {
  clientOrderId: string;
  qty: number;
  reason: string;
  submitTs: number;
  immediate: boolean;
  filledQty: number;
  avgFillPrice: number | null;
  commission: number;
  /** スリッページを測る基準の価格。発注直前の気配の仲値、取れなければ次の足の始値か直前の終値(refSource を見る)。 */
  refPrice: number | null;
  /** refPrice の出どころ。quote は発注直前の気配の仲値。古い状態には無いので、読むときは ?? null で扱う。 */
  refSource: "quote" | "bar_open" | "last_close" | null;
  /** 証券会社が受け付けたか分からない。 */
  uncertain: boolean;
  ageBars: number;
}

export interface EntryLot {
  ts: number;
  qty: number;
  price: number;
  commission: number;
}

export interface EngineState {
  day: DayKey | null;
  minute: number;
  /** データの欠けなどで、当日は建てない。 */
  blocked: boolean;
  /** 人が新規の建玉を止めている。 */
  paused: boolean;
  /** 引けの決済に入った。 */
  closing: boolean;
  dayFinished: boolean;
  cash: number;
  position: number;
  equityStart: number;
  /** 当日の建玉の基準にする株数。 */
  shares: number;
  nOrders: number;
  orderSeq: number;
  entry: EntryLot | null;
  openOrder: OpenOrder | null;
  mismatches: number;
  lastBarTs: number | null;
  lastClose: number | null;
  lastTarget: number;
  fillsToday: number;
  slippageCostToday: number;
  risk: RiskState;
}

export interface EngineTrade {
  day: DayKey;
  entryTs: number;
  exitTs: number;
  side: 1 | -1;
  qty: number;
  entryPrice: number;
  exitPrice: number;
  cost: number;
  pnl: number;
}

export interface EngineDailyRow {
  day: DayKey;
  equityStart: number;
  pnl: number;
  equityEnd: number;
  nOrders: number;
  nFills: number;
  /** 基準の価格に対して、約定が不利にずれた金額の合計。 */
  slippageCost: number;
}

export interface EngineDeps {
  strategy: Strategy;
  broker: Broker;
  risk?: RiskManager;
  journal?: Journal;
  /** 日ごとの建玉の割合。省略時は 1。 */
  exposure?: (day: DayKey) => number;
}

export class TradingEngine {
  readonly config: EngineConfig;
  readonly strategy: Strategy;
  readonly broker: Broker;
  readonly risk: RiskManager;
  private readonly journal: Journal;
  private readonly exposure?: (day: DayKey) => number;
  state: EngineState;
  /** 終わった日の成績。取り出したら空にしてよい。 */
  daily: Array<EngineDailyRow> = [];
  trades: Array<EngineTrade> = [];
  riskCounts: Record<string, number> = {};
  private fillsAtClose = false;

  constructor(
    config: Pick<EngineConfig, "bookId" | "symbol" | "capital"> & Partial<EngineConfig>,
    deps: EngineDeps,
  ) {
    this.config = { ...DEFAULT_ENGINE_CONFIG, ...config };
    if (!(this.config.capital > 0)) {
      throw new Error("capital は正の数を指定してください");
    }
    if (!(this.config.leverage > 0)) {
      throw new Error("leverage は正の数を指定してください");
    }
    this.strategy = deps.strategy;
    this.broker = deps.broker;
    this.risk = deps.risk ?? new RiskManager();
    this.journal = deps.journal ?? NULL_JOURNAL;
    this.exposure = deps.exposure;
    this.state = {
      day: null,
      minute: -1,
      blocked: false,
      paused: false,
      closing: false,
      dayFinished: false,
      cash: this.config.capital,
      position: 0,
      equityStart: this.config.capital,
      shares: 0,
      nOrders: 0,
      orderSeq: 0,
      entry: null,
      openOrder: null,
      mismatches: 0,
      lastBarTs: null,
      lastClose: null,
      lastTarget: 0,
      fillsToday: 0,
      slippageCostToday: 0,
      risk: this.risk.state,
    };
  }

  /** 保存した状態から戻す。戦略と証券会社の状態は別に戻すこと。 */
  restore(state: EngineState): void {
    this.state = structuredClone(state);
    this.risk.state = this.state.risk;
  }

  snapshot(): EngineState {
    return structuredClone({ ...this.state, risk: this.risk.state });
  }

  /** 含み損益を入れた資金。 */
  equity(mark: number | null = this.state.lastClose): number {
    return this.state.cash + (mark === null ? 0 : this.state.position * mark);
  }

  /** ウォームアップ用。戦略にだけ足を渡し、売買はしない。 */
  warmup(bar: Bar): void {
    this.strategy.onBar(bar);
  }

  async onBar(bar: Bar): Promise<void> {
    const position = sessionPosition(bar.ts);
    if (!position) {
      return;
    }
    const state = this.state;
    // 同じ足や古い足を二度処理しない(取り直しに備える)。
    if (state.lastBarTs !== null && bar.ts <= state.lastBarTs) {
      return;
    }
    const { day, minute } = position;
    const atClose = minute === lastMinute(day);

    if (day !== state.day) {
      await this.startDay(bar, day, minute);
    } else if (minute !== state.minute + 1) {
      this.recordRisk(bar.ts, { reason: "data_gap", minute });
      if (!state.blocked && state.openOrder) {
        await this.cancelOpenOrder(bar.ts);
      }
      state.blocked = true;
    }
    state.minute = minute;
    state.lastBarTs = bar.ts;

    this.broker.onBar?.(bar);
    if (state.openOrder && state.openOrder.refPrice === null) {
      state.openOrder.refPrice = bar.open;
      state.openOrder.refSource = "bar_open";
    }
    await this.syncOrders(bar.ts);
    state.lastClose = bar.close;

    const target = this.strategy.onBar(bar, position);
    state.lastTarget = target;
    if (this.strategy.isDecision(minute)) {
      this.write("decision", bar.ts, { target, close: bar.close, ...this.strategy.diagnostics() });
    }

    if (this.broker.reconcilable) {
      await this.reconcile(bar.ts);
    }
    const halted = this.checkRisk(bar.ts, bar.close);

    if (atClose && this.config.closeOnLastBar) {
      await this.closeOut(bar.ts, "close");
      await this.finishDay(bar.ts, bar.close);
      return;
    }
    if (state.dayFinished) {
      return;
    }
    await this.rebalance(bar.ts, target, halted);
  }

  /** 実時間用。引けの前に呼び、建玉を成行で決済する。決済が済むまで何度呼んでもよい。 */
  async beginClose(ts: number): Promise<void> {
    const state = this.state;
    if (state.day === null || state.dayFinished) {
      return;
    }
    if (!state.closing) {
      state.closing = true;
      this.write("control", ts, { action: "begin_close", position: state.position });
    }
    await this.syncOrders(ts);
    if (state.openOrder && !state.openOrder.immediate) {
      await this.cancelOpenOrder(ts);
    }
    await this.closeOut(ts, "close");
  }

  /** 実時間用。引けの後に呼び、1日を締める。建玉が残っていれば決済の漏れとして止める。 */
  async finishDay(ts: number, mark: number | null = this.state.lastClose): Promise<void> {
    const state = this.state;
    if (state.day === null || state.dayFinished) {
      return;
    }
    await this.syncOrders(ts);
    if (state.position !== 0 || state.openOrder) {
      this.write("incident", ts, {
        type: "unflat_at_close",
        position: state.position,
        openOrder: state.openOrder?.clientOrderId ?? null,
      });
      this.recordRisk(ts, this.risk.stop("unflat_at_close", { position: state.position }));
    }
    const equityEnd = this.equity(mark);
    if (this.fillsAtClose) {
      this.checkRisk(ts, mark ?? Number.NaN, equityEnd);
    }
    const row: EngineDailyRow = {
      day: state.day,
      equityStart: state.equityStart,
      pnl: equityEnd - state.equityStart,
      equityEnd,
      nOrders: state.nOrders,
      nFills: state.fillsToday,
      slippageCost: state.slippageCostToday,
    };
    this.daily.push(row);
    this.write("day_end", ts, { ...row, date: dayKeyToIso(row.day) });
    state.dayFinished = true;
    state.closing = false;
    this.fillsAtClose = false;
  }

  /** 新規の建玉を止める。持っている建玉は戦略が手仕舞うまで残す。 */
  pause(ts: number): void {
    if (this.state.paused) {
      return;
    }
    this.state.paused = true;
    this.write("control", ts, { action: "pause" });
  }

  resume(ts: number): void {
    if (!this.state.paused) {
      return;
    }
    this.state.paused = false;
    this.write("control", ts, { action: "resume" });
  }

  /** 全決済。新規の建玉を止め、持っている建玉を成行で決済する。 */
  async flatten(ts: number): Promise<void> {
    this.state.paused = true;
    this.write("control", ts, { action: "flatten", position: this.state.position });
    await this.syncOrders(ts);
    if (this.state.openOrder) {
      await this.cancelOpenOrder(ts);
    }
    await this.closeOut(ts, "manual_flatten");
  }

  /** 緊急停止。建玉を決済し、人が解除するまで新規の注文を止める。 */
  async kill(ts: number): Promise<void> {
    this.write("control", ts, { action: "kill" });
    this.recordRisk(ts, this.risk.stop("kill_switch"));
    await this.syncOrders(ts);
    if (this.state.openOrder) {
      await this.cancelOpenOrder(ts);
    }
    await this.closeOut(ts, "risk");
  }

  /** 停止の解除。建玉と未約定の注文が無いときだけできる。 */
  resetStop(ts: number): boolean {
    if (this.state.position !== 0 || this.state.openOrder) {
      return false;
    }
    this.risk.reset(this.state.cash);
    this.state.mismatches = 0;
    this.write("control", ts, { action: "reset_stop" });
    return true;
  }

  private async startDay(bar: Bar, day: DayKey, minute: number): Promise<void> {
    const state = this.state;
    if (state.day !== null && !state.dayFinished) {
      // 前の日を締められなかった(実時間で引けの処理を逃した)。
      this.write("incident", bar.ts, { type: "day_not_finished", date: dayKeyToIso(state.day) });
      await this.finishDay(bar.ts, state.lastClose);
    }
    const carried = state.position !== 0 || state.openOrder !== null;
    state.day = day;
    state.dayFinished = false;
    state.closing = false;
    state.equityStart = state.cash + state.position * bar.open;
    const exposure = this.exposure ? this.exposure(day) : 1;
    const shares = Math.floor((state.equityStart * this.config.leverage * exposure) / bar.open);
    state.shares = shares > 0 ? shares : 0;
    state.nOrders = 0;
    state.orderSeq = 0;
    state.fillsToday = 0;
    state.slippageCostToday = 0;
    state.blocked = minute !== 0;
    this.fillsAtClose = false;
    this.write("day_start", bar.ts, {
      date: dayKeyToIso(day),
      equityStart: state.equityStart,
      shares: state.shares,
    });
    if (state.blocked) {
      this.recordRisk(bar.ts, { reason: "missing_open", minute });
    }
    if (carried) {
      // 持ち越しはしない前提。残っていたら、その日は建てずに決済だけする。
      this.write("incident", bar.ts, { type: "carried_position", position: state.position });
      state.blocked = true;
    }
  }

  private async rebalance(ts: number, target: number, halted: boolean): Promise<void> {
    const state = this.state;
    let desired: number;
    if (state.blocked || halted || state.closing) {
      desired = 0;
    } else if (state.paused) {
      const sameSide = target !== 0 && Math.sign(target) === Math.sign(state.position);
      desired = sameSide ? state.position : 0;
    } else {
      desired = target * state.shares;
    }
    if (state.openOrder) {
      state.openOrder.ageBars++;
      if (state.openOrder.ageBars > this.config.maxOrderAgeBars) {
        this.write("incident", ts, {
          type: "stale_order",
          clientOrderId: state.openOrder.clientOrderId,
        });
        await this.cancelOpenOrder(ts);
      }
      return;
    }
    const qty = desired - state.position;
    if (!qty) {
      return;
    }
    let reason = "target";
    if (state.blocked) {
      reason = "data_gap";
    } else if (halted) {
      reason = "risk";
    } else if (state.closing) {
      reason = "close";
    } else if (state.paused) {
      reason = "paused";
    }
    const reversal =
      this.config.splitReversals &&
      state.position !== 0 &&
      desired !== 0 &&
      Math.sign(desired) !== Math.sign(state.position);
    if (!reversal) {
      await this.submit(ts, qty, reason, false);
      return;
    }
    // まず決済し、約定を確かめてから反対の向きを建てる。約定がまだなら次の足で建てる。
    await this.submit(ts, -state.position, reason, false);
    if (!state.openOrder && state.position === 0 && !this.risk.halted) {
      await this.submit(ts, desired, reason, false);
    }
  }

  private async closeOut(ts: number, reason: string): Promise<void> {
    const state = this.state;
    if (state.openOrder || state.position === 0) {
      return;
    }
    this.fillsAtClose = true;
    await this.submit(ts, -state.position, state.blocked ? "data_gap" : reason, true);
  }

  private async submit(ts: number, qty: number, reason: string, immediate: boolean): Promise<void> {
    const state = this.state;
    const prefix = this.config.orderPrefix ?? this.config.bookId;
    const clientOrderId = `${prefix}-${state.day}-${++state.orderSeq}`;
    state.nOrders++;
    // 発注の直前の気配の仲値を基準にする。取れなければ今までどおりの決め方。
    let quotePrice: number | null = null;
    if (this.broker.referencePrice) {
      try {
        quotePrice = await this.broker.referencePrice(this.config.symbol);
      } catch {
        quotePrice = null;
      }
    }
    const hasQuote = quotePrice !== null && Number.isFinite(quotePrice);
    state.openOrder = {
      clientOrderId,
      qty,
      reason,
      submitTs: ts,
      immediate,
      filledQty: 0,
      avgFillPrice: null,
      commission: 0,
      refPrice: hasQuote ? quotePrice : immediate ? state.lastClose : null,
      refSource: hasQuote ? "quote" : immediate ? "last_close" : null,
      uncertain: false,
      ageBars: 0,
    };
    this.write("order", ts, { clientOrderId, qty, reason, symbol: this.config.symbol, immediate });
    try {
      const result = await this.broker.submit({
        clientOrderId,
        symbol: this.config.symbol,
        qty,
        reason,
        ts,
        immediate,
      });
      this.risk.recordOrderResult(true);
      this.applyOrderState(result, ts);
    } catch (error) {
      const uncertain = !(error instanceof BrokerError) || error.uncertain;
      this.write("incident", ts, {
        type: "order_error",
        clientOrderId,
        uncertain,
        message: error instanceof Error ? error.message : String(error),
      });
      this.recordRisk(ts, this.risk.recordOrderResult(false));
      // 受け付けられていないことが確実なら注文を消す。分からなければ次の足で照会する。
      if (uncertain) {
        state.openOrder.uncertain = true;
      } else {
        state.openOrder = null;
      }
    }
  }

  private async cancelOpenOrder(ts: number): Promise<void> {
    const open = this.state.openOrder;
    if (!open) {
      return;
    }
    try {
      await this.broker.cancel(open.clientOrderId);
      this.write("order_update", ts, { clientOrderId: open.clientOrderId, status: "cancel_sent" });
    } catch (error) {
      this.write("incident", ts, {
        type: "cancel_error",
        clientOrderId: open.clientOrderId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
    await this.syncOrders(ts);
  }

  /** 未約定の注文の状態を証券会社に問い合わせ、約定を帳簿に反映する。 */
  async syncOrders(ts: number): Promise<void> {
    const open = this.state.openOrder;
    if (!open) {
      return;
    }
    let result: OrderState | null;
    try {
      result = await this.broker.getOrder(open.clientOrderId);
    } catch (error) {
      this.write("incident", ts, {
        type: "order_query_error",
        clientOrderId: open.clientOrderId,
        message: error instanceof Error ? error.message : String(error),
      });
      this.recordRisk(ts, this.risk.recordOrderResult(false));
      return;
    }
    if (result === null) {
      if (open.uncertain) {
        // 応答が途切れた発注は、受け付けられていなかった。
        this.write("order_update", ts, {
          clientOrderId: open.clientOrderId,
          status: "not_accepted",
        });
        this.state.openOrder = null;
      }
      return;
    }
    open.uncertain = false;
    this.applyOrderState(result, ts);
  }

  private applyOrderState(result: OrderState, ts: number): void {
    const state = this.state;
    const open = state.openOrder;
    if (!open || open.clientOrderId !== result.clientOrderId) {
      return;
    }
    const delta = result.filledQty - open.filledQty;
    if (delta !== 0 && result.avgFillPrice !== null) {
      const price =
        open.filledQty === 0
          ? result.avgFillPrice
          : (result.avgFillPrice * result.filledQty - (open.avgFillPrice ?? 0) * open.filledQty) /
            delta;
      this.applyFill({
        clientOrderId: open.clientOrderId,
        ts: result.filledTs ?? ts,
        qty: delta,
        price,
        commission: result.commission - open.commission,
        reason: open.reason,
        refPrice: open.refPrice ?? state.lastClose,
        refSource: open.refPrice === null ? "last_close" : (open.refSource ?? null),
      });
      open.filledQty = result.filledQty;
      open.avgFillPrice = result.avgFillPrice;
      open.commission = result.commission;
    }
    if (TERMINAL_STATUSES.has(result.status)) {
      if (result.status !== "filled") {
        this.write("order_update", ts, {
          clientOrderId: open.clientOrderId,
          status: result.status,
          filledQty: result.filledQty,
          rejectReason: result.rejectReason,
        });
        if (result.status === "rejected") {
          this.recordRisk(ts, this.risk.recordOrderResult(false));
        }
      }
      state.openOrder = null;
    }
  }

  private applyFill(fill: {
    clientOrderId: string;
    ts: number;
    qty: number;
    price: number;
    commission: number;
    reason: string;
    refPrice: number | null;
    refSource: OpenOrder["refSource"];
  }): void {
    const state = this.state;
    state.cash -= fill.qty * fill.price + fill.commission;
    state.position += fill.qty;
    state.fillsToday++;
    const direction = fill.qty > 0 ? 1 : -1;
    const slippage = fill.refPrice === null ? null : direction * (fill.price - fill.refPrice);
    if (slippage !== null) {
      state.slippageCostToday += slippage * Math.abs(fill.qty);
    }
    this.write("fill", fill.ts, {
      clientOrderId: fill.clientOrderId,
      qty: fill.qty,
      price: fill.price,
      commission: fill.commission,
      reason: fill.reason,
      refPrice: fill.refPrice,
      refSource: fill.refSource,
      slippagePerShare: slippage,
    });

    const entry = state.entry;
    if (!entry) {
      state.entry = { ts: fill.ts, qty: fill.qty, price: fill.price, commission: fill.commission };
      return;
    }
    if (Math.sign(entry.qty) === Math.sign(fill.qty)) {
      // 買い増し・売り増し(部分約定など)。平均の価格にまとめる。
      const qty = entry.qty + fill.qty;
      entry.price = (entry.price * entry.qty + fill.price * fill.qty) / qty;
      entry.qty = qty;
      entry.commission += fill.commission;
      return;
    }
    // 反転の手数料を、決済する株数と新しく建てる株数で按分する。
    const closeQty = Math.min(Math.abs(entry.qty), Math.abs(fill.qty));
    const exitFee = (fill.commission * closeQty) / Math.abs(fill.qty);
    const entryFee = (entry.commission * closeQty) / Math.abs(entry.qty);
    const side = entry.qty > 0 ? 1 : -1;
    const fees = entryFee + exitFee;
    this.trades.push({
      day: state.day!,
      entryTs: entry.ts,
      exitTs: fill.ts,
      side,
      qty: closeQty,
      entryPrice: entry.price,
      exitPrice: fill.price,
      cost: fees,
      pnl: side * closeQty * (fill.price - entry.price) - fees,
    });
    const remaining = entry.qty + fill.qty;
    if (remaining === 0) {
      state.entry = null;
    } else if (Math.sign(remaining) === side) {
      entry.qty = remaining;
      entry.commission -= entryFee;
    } else {
      state.entry = {
        ts: fill.ts,
        qty: remaining,
        price: fill.price,
        commission: fill.commission - exitFee,
      };
    }
  }

  /** 証券会社の建玉と帳簿を突き合わせる。合わないことが続いたら証券会社を正として止める。 */
  private async reconcile(ts: number): Promise<void> {
    const state = this.state;
    if (state.openOrder) {
      return;
    }
    let brokerPosition: number;
    try {
      brokerPosition = await this.broker.position(this.config.symbol);
    } catch (error) {
      this.write("incident", ts, {
        type: "position_query_error",
        message: error instanceof Error ? error.message : String(error),
      });
      this.recordRisk(ts, this.risk.recordOrderResult(false));
      return;
    }
    if (brokerPosition === state.position) {
      state.mismatches = 0;
      return;
    }
    state.mismatches++;
    this.write("incident", ts, {
      type: "position_mismatch",
      ledger: state.position,
      broker: brokerPosition,
      count: state.mismatches,
    });
    if (state.mismatches >= this.config.maxMismatches) {
      state.position = brokerPosition;
      state.entry =
        brokerPosition === 0
          ? null
          : { ts, qty: brokerPosition, price: state.lastClose ?? 0, commission: 0 };
      this.recordRisk(ts, this.risk.stop("position_mismatch", { broker: brokerPosition }));
    }
  }

  private checkRisk(ts: number, mark: number, equity?: number): boolean {
    const state = this.state;
    const marked = equity ?? state.cash + state.position * mark;
    const event = this.risk.check(state.day!, marked, state.equityStart, state.nOrders);
    this.recordRisk(ts, event);
    return this.risk.halted;
  }

  private recordRisk(ts: number, event: RiskEvent | null): void {
    if (!event) {
      return;
    }
    this.riskCounts[event.reason] = (this.riskCounts[event.reason] ?? 0) + 1;
    const date = this.state.day === null ? null : dayKeyToIso(this.state.day);
    this.write("risk", ts, { date, ...event });
  }

  private write(kind: JournalKind, ts: number, fields: Record<string, unknown>): void {
    this.journal.write({ kind, ts, book: this.config.bookId, fields });
  }
}
