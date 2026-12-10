/**
 * 実時間の売買の段取り。毎分 1 回(足が遅れたら数秒後にもう一度)呼ばれる。
 *
 *   寄り付きの前 … 証券会社のカレンダーを確かめ、過去の足で戦略を温める
 *   取引時間中   … 確定した 1 分足を取り込み、帳簿ごとのエンジンに渡す
 *   引けの前     … 建玉を成行で決済する
 *   引けの後     … 1 日を締め、確定した足で判断と損益を突き合わせる
 *
 * 状態はすべて TraderState に入れて保存する。何度呼んでも、同じ足を二度処理しない。
 * Cloudflare に依存する部分(保存先、通知、時計)は外から渡すので、そのままテストできる。
 */

import { AlpacaClient } from "../core/alpaca/client";
import type { FetchLike } from "../core/alpaca/client";
import { barsFromAlpaca, fetchBarsRange, fillMissingMinutes } from "../core/alpaca/data";
import { MockAlpaca } from "../core/alpaca/mock";
import type { MockAlpacaSnapshot } from "../core/alpaca/mock";
import { runBacktest } from "../core/backtest";
import { barAt, toSessionSeries } from "../core/bars";
import type { Bar } from "../core/bars";
import { AlpacaBroker } from "../core/broker/alpaca";
import { SimBroker } from "../core/broker/sim";
import type { SimBrokerSnapshot } from "../core/broker/sim";
import type { Broker } from "../core/broker/types";
import { isTradingDay, nextTradingDay } from "../core/calendar";
import { TradingEngine } from "../core/engine";
import type { EngineDailyRow, EngineState, EngineTrade } from "../core/engine";
import { MemoryJournal } from "../core/journal";
import type { JournalRecord } from "../core/journal";
import { RiskManager } from "../core/risk";
import { computeTargets } from "../core/signals";
import { IntradayMomentum } from "../core/strategy/intraday-momentum";
import type {
  IntradayMomentumParams,
  IntradayMomentumSnapshot,
} from "../core/strategy/intraday-momentum";
import {
  MINUTE_MS,
  addDays,
  dayKeyToIso,
  nyDayAndMinute,
  nyToUtcMs,
  sessionCloseUtcMs,
  sessionOpenUtcMs,
  sessionPosition,
  weekdayOf,
} from "../core/time";
import type { DayKey } from "../core/time";
import type { RuntimeConfig } from "./config";
import { demoBarSource } from "./demo";
import type { Notifier } from "./notify";
import type { DayReconciliation, Store, StoredBar } from "./store";

export interface BookSnapshot {
  engine: EngineState;
  strategy: IntradayMomentumSnapshot;
  sim: SimBrokerSnapshot | null;
}

export interface TraderState {
  version: 1;
  /** 注文番号に混ぜる値。状態を作り直すたびに変わる。 */
  nonce: string;
  books: Record<string, BookSnapshot>;
  session: { day: DayKey; openMs: number; closeMs: number } | null;
  preparedDay: DayKey | null;
  prepareFailures: number;
  finishedDay: DayKey | null;
  reconciledDay: DayKey | null;
  reconcileFailures: number;
  lastBarTs: number | null;
  lastBarClose: number | null;
  /** 足が届かず、直前の終値で補った本数(続けて何本か)。 */
  trailingFills: number;
  staleReported: boolean;
  /** 当日の判断(帳簿 → 分 → 目標の向き)。引けのあとの突き合わせに使う。 */
  decisions: Record<string, Record<string, number>>;
  dayEquityStart: Record<string, number>;
  dayPnl: Record<string, number>;
  lastTickAt: number | null;
  lastNote: string;
  demo: { now: number; mock: MockAlpacaSnapshot | null } | null;
}

export function initialState(nonce: string): TraderState {
  return {
    version: 1,
    nonce,
    books: {},
    session: null,
    preparedDay: null,
    prepareFailures: 0,
    finishedDay: null,
    reconciledDay: null,
    reconcileFailures: 0,
    lastBarTs: null,
    lastBarClose: null,
    trailingFills: 0,
    staleReported: false,
    decisions: {},
    dayEquityStart: {},
    dayPnl: {},
    lastTickAt: null,
    lastNote: "まだ動いていません",
    demo: null,
  };
}

export interface RuntimeDeps {
  store: Store;
  notify: Notifier;
  keyId?: string;
  secretKey?: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  /** 実弾のときだけ使う。仮想売買の段階に合格しているか。 */
  stageGatePassed?: () => Promise<boolean>;
}

export interface TickResult {
  note: string;
  /** 足が遅れているなど、数秒後にもう一度呼んでほしいとき。 */
  retryInMs: number | null;
}

export interface BookStatus {
  id: string;
  label: string;
  position: number;
  shares: number;
  cash: number;
  equity: number;
  equityStart: number;
  pnlToday: number;
  nOrders: number;
  lastTarget: number;
  paused: boolean;
  blocked: boolean;
  closing: boolean;
  haltedForDay: boolean;
  stopped: boolean;
  stopReason: string | null;
  peakEquity: number | null;
  maxDrawdown: number;
  openOrder: { clientOrderId: string; qty: number; reason: string } | null;
  allowShort: boolean;
}

export interface TraderStatus {
  mode: RuntimeConfig["mode"];
  symbol: string;
  now: number;
  session: TraderState["session"];
  phase: "idle" | "preparing" | "open" | "closing" | "closed";
  lastBarTs: number | null;
  lastBarClose: number | null;
  lastTickAt: number | null;
  lastNote: string;
  books: Array<BookStatus>;
  risk: RuntimeConfig["risk"];
}

interface Book {
  id: string;
  params: IntradayMomentumParams;
  engine: TradingEngine;
  strategy: IntradayMomentum;
  sim: SimBroker | null;
}

const BOOK_LABELS: Record<string, string> = { main: "主の帳簿", shadow: "影の帳簿(発注なし)" };

function hhmmToMinutes(text: string): number {
  const match = /^(\d{1,2}):?(\d{2})$/.exec(text);
  if (!match) {
    throw new Error(`時刻を読めません: ${text}`);
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

export class TraderRuntime {
  readonly client: AlpacaClient;
  private readonly journal = new MemoryJournal();
  private readonly books = new Map<string, Book>();
  private readonly mock: MockAlpaca | null = null;
  private readonly sleep: (ms: number) => Promise<void>;
  private now = 0;
  private pendingBars: Array<StoredBar> = [];
  private pendingTrades: Array<{ book: string; trades: Array<EngineTrade> }> = [];
  private pendingDaily: Array<{ book: string; rows: Array<EngineDailyRow> }> = [];
  private pendingNotices: Array<string> = [];
  private pendingReconciliations: Array<DayReconciliation> = [];
  private decisionCursor = 0;

  constructor(
    readonly config: RuntimeConfig,
    readonly state: TraderState,
    private readonly deps: RuntimeDeps,
  ) {
    const demo = config.mode === "demo";
    this.sleep =
      deps.sleep ??
      (demo
        ? async () => {}
        : (ms) =>
            new Promise((resolve) => {
              setTimeout(resolve, ms);
            }));
    if (demo) {
      if (!state.demo) {
        state.demo = { now: defaultDemoStart(Date.now(), config.prepareLeadMinutes), mock: null };
      }
      this.mock = new MockAlpaca({
        now: () => this.now,
        barSource: demoBarSource,
        cash: config.capital,
        halfSpread: 0.005,
      });
      if (state.demo.mock) {
        this.mock.restore(state.demo.mock);
      }
      this.now = state.demo.now;
      this.client = new AlpacaClient({
        fetch: this.mock.fetch,
        sleep: async () => {},
        maxAttempts: 2,
      });
    } else {
      this.client = new AlpacaClient({
        keyId: deps.keyId,
        secretKey: deps.secretKey,
        tradingUrl: config.tradingUrl,
        dataUrl: config.dataUrl,
        fetch: deps.fetch,
        sleep: this.sleep,
        maxAttempts: 3,
        timeoutMs: 10_000,
      });
    }
    this.hydrate();
  }

  private hydrate(): void {
    this.books.clear();
    const definitions: Array<[string, IntradayMomentumParams | null]> = [
      ["main", this.config.mainParams],
      ["shadow", this.config.shadowParams],
    ];
    for (const [id, params] of definitions) {
      if (!params) {
        continue;
      }
      const saved = this.state.books[id];
      const strategy = new IntradayMomentum(params);
      if (saved) {
        strategy.restore(saved.strategy);
      }
      let sim: SimBroker | null = null;
      let broker: Broker;
      if (id === "main") {
        broker = new AlpacaBroker(this.client, {
          sleep: this.sleep,
          settlePolls: this.config.mode === "demo" ? 1 : 3,
          quoteFeed: this.config.liveFeed,
          // demo は模擬の時刻で動くので、気配の古さもその時刻で測る。
          now: () => (this.config.mode === "demo" ? this.now : Date.now()),
        });
      } else {
        sim = new SimBroker(this.config.shadowCost);
        if (saved?.sim) {
          sim.restore(saved.sim);
        }
        broker = sim;
      }
      const engine = new TradingEngine(
        {
          bookId: id,
          orderPrefix: `udt${this.state.nonce}-${id}`,
          symbol: this.config.symbol,
          capital: this.config.capital,
          closeOnLastBar: false,
          splitReversals: id === "main",
        },
        { strategy, broker, risk: new RiskManager(this.config.risk), journal: this.journal },
      );
      if (saved) {
        engine.restore(saved.engine);
      }
      this.books.set(id, { id, params, engine, strategy, sim });
    }
  }

  /** エンジンの状態を、保存する形に書き戻す。 */
  private dehydrate(): void {
    for (const book of this.books.values()) {
      this.state.books[book.id] = {
        engine: book.engine.snapshot(),
        strategy: book.strategy.snapshot({ compact: true }),
        sim: book.sim?.snapshot() ?? null,
      };
    }
    for (const id of Object.keys(this.state.books)) {
      if (!this.books.has(id)) {
        delete this.state.books[id];
      }
    }
    if (this.state.demo && this.mock) {
      this.state.demo.mock = this.mock.snapshot();
      this.state.demo.now = this.now;
    }
  }

  private system(kind: "incident" | "control", fields: Record<string, unknown>): void {
    this.journal.write({ kind, ts: this.now, book: "system", fields });
  }

  /** 毎分の処理。実時間では now に今の時刻を渡す。デモでは状態の中の仮の時刻を使う。 */
  async tick(now?: number): Promise<TickResult> {
    if (this.config.mode !== "demo") {
      this.now = now ?? Date.now();
    } else if (now !== undefined) {
      this.now = now;
    }
    const result = await this.safeStep();
    this.state.lastTickAt = this.now;
    this.state.lastNote = result.note;
    await this.flush();
    return result;
  }

  /**
   * 発注のあとで例外が外に漏れると、保存の前の状態に巻き戻されて帳簿と証券会社がずれる。
   * 想定外の例外もここで受け止め、記録して状態は必ず保存する。
   */
  private async safeStep(): Promise<TickResult> {
    try {
      return await this.step();
    } catch (error) {
      this.system("incident", { type: "tick_error", message: messageOf(error) });
      return { note: `処理中にエラーが起きました: ${messageOf(error)}`, retryInMs: null };
    }
  }

  private async step(): Promise<TickResult> {
    const state = this.state;
    const now = this.now;
    const { day, minuteOfDay } = nyDayAndMinute(now);
    const weekday = weekdayOf(day);
    const openMinute = 9 * 60 + 30;

    if (state.preparedDay !== day) {
      const inWindow =
        weekday >= 1 &&
        weekday <= 5 &&
        minuteOfDay >= openMinute - this.config.prepareLeadMinutes &&
        minuteOfDay < 16 * 60;
      if (!inWindow) {
        return { note: "取引時間外です", retryInMs: null };
      }
      await this.prepare(day);
      if (state.preparedDay !== day) {
        return { note: "準備をやり直します", retryInMs: 15_000 };
      }
    }
    const session = state.session?.day === day ? state.session : null;
    if (!session) {
      return { note: "今日は売買しません", retryInMs: null };
    }
    if (now < session.openMs) {
      return { note: "寄り付きを待っています", retryInMs: null };
    }

    if (state.finishedDay !== day) {
      const late = await this.ingest(session);
      const closeLeadMs = this.config.closeLeadMinutes * MINUTE_MS;
      if (now >= session.closeMs - closeLeadMs && now < session.closeMs + MINUTE_MS) {
        for (const book of this.books.values()) {
          await book.engine.beginClose(now);
        }
      }
      if (now >= session.closeMs + 5000) {
        await this.finishDay(day);
        return { note: "引けました。1日を締めました", retryInMs: null };
      }
      if (now >= session.closeMs - closeLeadMs) {
        return { note: "引けの決済をしています", retryInMs: late ? 3000 : null };
      }
      return {
        note: late ? "足の到着を待っています" : "取引時間中です",
        retryInMs: late ? 3000 : null,
      };
    }
    if (state.reconciledDay !== day && now >= session.closeMs + 20 * MINUTE_MS) {
      await this.reconcileDay(day);
      return { note: "確定した足と突き合わせました", retryInMs: null };
    }
    if (state.reconciledDay !== day) {
      return { note: "確定した足を待っています", retryInMs: null };
    }
    return { note: "今日の売買は終わりました", retryInMs: null };
  }

  private async prepare(day: DayKey): Promise<void> {
    const state = this.state;
    const iso = dayKeyToIso(day);
    const skipDay = (reason: string, notify: boolean) => {
      state.session = null;
      state.preparedDay = day;
      state.prepareFailures = 0;
      this.system("control", { action: "skip_day", date: iso, reason });
      if (notify) {
        this.pendingNotices.push(`${iso} は売買しません: ${reason}`);
      }
    };

    const ruleOpen = isTradingDay(day);
    const openMs = sessionOpenUtcMs(day);
    const closeMs = sessionCloseUtcMs(day);
    try {
      const calendar = await this.client.getCalendar(iso, iso);
      const entry = calendar.find((c) => c.date === iso);
      if (!entry) {
        if (ruleOpen) {
          this.system("incident", { type: "calendar_mismatch", date: iso, broker: null });
        }
        return skipDay("証券会社のカレンダーでは休場です", ruleOpen);
      }
      const brokerOpen = nyToUtcMs(day, hhmmToMinutes(entry.open));
      const brokerClose = nyToUtcMs(day, hhmmToMinutes(entry.close));
      if (!ruleOpen || brokerOpen !== openMs || brokerClose !== closeMs) {
        // 取引時間の認識がずれたまま動かすと、引けの決済を誤る。分からないときは建てない。
        this.system("incident", { type: "calendar_mismatch", date: iso, broker: entry });
        return skipDay("証券会社のカレンダーと、内蔵の規則が食い違っています", true);
      }
    } catch (error) {
      this.system("incident", { type: "calendar_unavailable", message: messageOf(error) });
      if (!ruleOpen) {
        return skipDay("休場日です(内蔵の規則)", false);
      }
    }

    if (this.config.mode === "live") {
      const allowed = this.deps.stageGatePassed ? await this.deps.stageGatePassed() : false;
      if (!allowed) {
        this.system("incident", { type: "live_locked" });
        return skipDay("仮想売買の段階に合格していないので、実弾では動かしません", true);
      }
    }

    try {
      const raw = await fetchBarsRange(
        this.client,
        this.config.symbol,
        addDays(day, -40),
        addDays(day, -1),
        {
          feed: this.config.historyFeed,
        },
      );
      const session = toSessionSeries(fillMissingMinutes(raw).bars);
      const days = session.days.slice(-this.config.warmupDays);
      for (const book of this.books.values()) {
        if (days.length < book.params.minLookbackDays) {
          throw new Error(`過去の足が ${days.length} 日分しかありません`);
        }
        // 毎日、確定した足から戦略を作り直す。前日までの実時間の足の誤差を持ち越さない。
        const strategy = new IntradayMomentum(book.params);
        for (const d of days) {
          for (let i = d.start; i < d.end; i++) {
            strategy.onBar(barAt(session, i));
          }
        }
        strategy.prime();
        state.books[book.id] = {
          engine: book.engine.snapshot(),
          strategy: strategy.snapshot({ compact: true }),
          sim: book.sim?.snapshot() ?? null,
        };
      }
      this.hydrate();
    } catch (error) {
      state.prepareFailures++;
      this.system("incident", {
        type: "prepare_failed",
        attempt: state.prepareFailures,
        message: messageOf(error),
      });
      if (this.now > openMs + 5 * MINUTE_MS) {
        skipDay("過去の足を取得できませんでした", true);
      }
      return;
    }

    state.session = { day, openMs, closeMs };
    state.preparedDay = day;
    state.prepareFailures = 0;
    state.lastBarTs = null;
    state.lastBarClose = null;
    state.trailingFills = 0;
    state.staleReported = false;
    state.decisions = {};
    state.dayEquityStart = {};
    state.dayPnl = {};
    state.reconcileFailures = 0;
    this.system("control", { action: "prepared", date: iso });
  }

  /** 確定した足を取り込み、エンジンに渡す。最新の足がまだ届いていなければ true を返す。 */
  private async ingest(session: NonNullable<TraderState["session"]>): Promise<boolean> {
    const state = this.state;
    const now = this.now;
    const from = state.lastBarTs === null ? session.openMs : state.lastBarTs + MINUTE_MS;
    const to = Math.min(now, session.closeMs);
    if (from + MINUTE_MS > to) {
      return false;
    }

    let rows: Array<Bar>;
    try {
      const fetched = await this.client.getBars({
        symbol: this.config.symbol,
        start: new Date(from).toISOString(),
        end: new Date(to - 1).toISOString(),
        feed: this.config.liveFeed,
      });
      const series = barsFromAlpaca(fetched);
      rows = Array.from({ length: series.length }, (_, i) => barAt(series, i))
        .filter((bar) => bar.ts >= from && bar.ts + MINUTE_MS <= now && bar.ts < session.closeMs)
        .sort((a, b) => a.ts - b.ts);
    } catch (error) {
      this.system("incident", { type: "bars_unavailable", message: messageOf(error) });
      return true;
    }

    const maxFill = this.config.maxFillGapMinutes;
    const out: Array<StoredBar> = [];
    let expected = from;
    let lastClose = state.lastBarClose;
    for (const bar of rows) {
      if (bar.ts < expected) {
        continue;
      }
      const gap = (bar.ts - expected) / MINUTE_MS;
      // 短い欠けは直前の終値で補う。長い欠けは補わず、エンジンに欠けとして検知させる。
      if (gap > 0 && gap <= maxFill && lastClose !== null) {
        for (let ts = expected; ts < bar.ts; ts += MINUTE_MS) {
          out.push(filler(ts, lastClose));
        }
      }
      out.push({ ...bar, filled: false });
      expected = bar.ts + MINUTE_MS;
      lastClose = bar.close;
      state.trailingFills = 0;
      state.staleReported = false;
    }

    let late = false;
    const latestComplete =
      Math.min(Math.floor(now / MINUTE_MS) * MINUTE_MS, session.closeMs) - MINUTE_MS;
    if (expected <= latestComplete) {
      const missing = (latestComplete - expected) / MINUTE_MS + 1;
      const waited = now - (latestComplete + MINUTE_MS);
      if (waited < this.config.lateBarGraceSeconds * 1000) {
        late = true;
      } else if (lastClose !== null && state.trailingFills + missing <= maxFill) {
        // 売買のなかった分は足が配信されない。判断の時刻を逃さないよう、直前の終値で補う。
        for (let ts = expected; ts <= latestComplete; ts += MINUTE_MS) {
          out.push(filler(ts, lastClose));
        }
        state.trailingFills += missing;
      } else if (!state.staleReported) {
        state.staleReported = true;
        this.system("incident", { type: "stale_data", missingMinutes: missing });
      }
    }

    // 途中から動き出したときや、しばらく止まっていたときは、古い足で発注しない。
    // 古い足は戦略にだけ渡し、最新の足だけをエンジンに渡す(エンジンは欠けとして扱い、建てない)。
    const catchUp = out.length > maxFill + 1;
    if (catchUp) {
      this.system("incident", { type: "catch_up", bars: out.length });
    }
    for (let i = 0; i < out.length; i++) {
      const bar = out[i]!;
      for (const book of this.books.values()) {
        if (catchUp && i < out.length - 1) {
          book.engine.warmup(bar);
        } else {
          await book.engine.onBar(bar);
        }
      }
      state.lastBarTs = bar.ts;
      state.lastBarClose = bar.close;
    }
    this.pendingBars.push(...out);
    this.collectDecisions();
    return late;
  }

  /** 引けのあとの突き合わせのために、当日の判断を状態に写す。 */
  private collectDecisions(): void {
    const records = this.journal.records;
    for (; this.decisionCursor < records.length; this.decisionCursor++) {
      const record = records[this.decisionCursor]!;
      if (record.kind !== "decision") {
        continue;
      }
      const position = sessionPosition(record.ts);
      if (!position) {
        continue;
      }
      const perBook = (this.state.decisions[record.book] ??= {});
      perBook[String(position.minute)] = Number(record.fields.target);
    }
  }

  private async finishDay(day: DayKey): Promise<void> {
    const state = this.state;
    const parts: Array<string> = [];
    for (const book of this.books.values()) {
      await book.engine.finishDay(this.now, state.lastBarClose);
      const row = book.engine.daily.find((r) => r.day === day);
      if (row) {
        state.dayEquityStart[book.id] = row.equityStart;
        state.dayPnl[book.id] = row.pnl;
        const sign = row.pnl >= 0 ? "+" : "";
        parts.push(
          `${BOOK_LABELS[book.id] ?? book.id} ${sign}${row.pnl.toFixed(2)} USD(注文 ${row.nOrders})`,
        );
      }
    }
    state.finishedDay = day;
    if (parts.length) {
      this.pendingNotices.push(`${dayKeyToIso(day)} の引け: ${parts.join(" / ")}`);
    }
  }

  /** 確定した足(SIP)で当日を再生し、実時間の判断・損益と突き合わせる。 */
  private async reconcileDay(day: DayKey): Promise<void> {
    const state = this.state;
    try {
      const raw = await fetchBarsRange(this.client, this.config.symbol, addDays(day, -40), day, {
        feed: this.config.historyFeed,
        // 無料プランは直近15分の SIP の足を取得できない。
        endBeforeMs: this.now - 16 * MINUTE_MS,
      });
      const session = toSessionSeries(fillMissingMinutes(raw).bars);
      const today = session.days.at(-1);
      if (!today || today.day !== day) {
        throw new Error("当日の確定した足がまだありません");
      }
      for (const book of this.books.values()) {
        const strategy = new IntradayMomentum(book.params);
        const targets = computeTargets(session, strategy);
        const live = state.decisions[book.id] ?? {};
        let mismatches = 0;
        for (let i = today.start; i < today.end; i++) {
          const minute = session.minute[i]!;
          if (!strategy.isDecision(minute)) {
            continue;
          }
          const liveTarget = live[String(minute)];
          // 引けの足は必ず 0 にするので比べない。
          if (i === today.end - 1) {
            continue;
          }
          if (liveTarget === undefined || liveTarget !== targets.target[i]) {
            mismatches++;
          }
        }
        const equityStart = state.dayEquityStart[book.id];
        let expectedPnl: number | null = null;
        if (equityStart !== undefined) {
          const result = runBacktest(
            { ...session, days: [today] },
            targets.target,
            targets.sigma,
            this.config.shadowCost,
            { initialEquity: equityStart },
          );
          expectedPnl = result.daily[0]?.tradable ? result.daily[0].pnl : null;
        }
        // その日の成績の行を保存したあとに書くので、ここではためておく。
        this.pendingReconciliations.push({
          book: book.id,
          day,
          expectedPnl,
          decisionMismatches: mismatches,
        });
        this.journal.write({
          kind: mismatches ? "incident" : "control",
          ts: this.now,
          book: book.id,
          fields: {
            ...(mismatches ? { type: "feed_divergence" } : { action: "reconciled" }),
            date: dayKeyToIso(day),
            decisionMismatches: mismatches,
            expectedPnl,
            actualPnl: state.dayPnl[book.id] ?? null,
          },
        });
      }
      state.reconciledDay = day;
    } catch (error) {
      state.reconcileFailures++;
      this.system("incident", {
        type: "reconcile_failed",
        attempt: state.reconcileFailures,
        message: messageOf(error),
      });
      if (state.reconcileFailures >= 5) {
        state.reconciledDay = day;
      }
    }
  }

  /** 人の操作。すべての帳簿に同じ操作をする。 */
  async control(
    action: "pause" | "resume" | "flatten" | "kill" | "reset",
  ): Promise<{ ok: boolean; message: string }> {
    if (this.config.mode !== "demo") {
      this.now = Date.now();
    }
    let ok = true;
    let message = "";
    // 型の外から来た値(知らない操作)を、停止の解除として扱わない。
    if (!["pause", "resume", "flatten", "kill", "reset"].includes(action)) {
      return { ok: false, message: "知らない操作です" };
    }
    for (const book of this.books.values()) {
      const engine = book.engine;
      try {
        if (action === "pause") {
          engine.pause(this.now);
        } else if (action === "resume") {
          engine.resume(this.now);
        } else if (action === "flatten") {
          await engine.flatten(this.now);
        } else if (action === "kill") {
          await engine.kill(this.now);
        } else if (!engine.resetStop(this.now)) {
          ok = false;
          message = "建玉か未約定の注文が残っているので、解除できません";
        } else {
          engine.resume(this.now);
        }
      } catch (error) {
        ok = false;
        message = `操作中にエラーが起きました: ${messageOf(error)}`;
        this.system("incident", { type: "control_error", action, message: messageOf(error) });
      }
    }
    const labels = {
      pause: "新規を停止しました",
      resume: "新規を再開しました",
      flatten: "全決済しました",
      kill: "緊急停止しました",
      reset: "停止を解除しました",
    };
    if (ok) {
      message = labels[action];
    }
    if (action === "kill" || action === "flatten") {
      this.pendingNotices.push(`操作: ${message}`);
    }
    await this.flush();
    return { ok, message };
  }

  /** デモ用。仮の時刻を進めながら毎分の処理を回す。時間外は次の準備の時刻まで飛ばす。 */
  async demoAdvance(options: { minutes?: number; untilDayDone?: boolean }): Promise<void> {
    if (this.config.mode !== "demo" || !this.state.demo) {
      throw new Error("デモのときだけ使えます");
    }
    const startReconciled = this.state.reconciledDay;
    const budget = options.untilDayDone ? 900 : Math.max(1, Math.min(options.minutes ?? 30, 900));
    for (let i = 0; i < budget; i++) {
      this.now += MINUTE_MS;
      const result = await this.safeStep();
      this.state.lastTickAt = this.now;
      this.state.lastNote = result.note;
      if (options.untilDayDone && this.state.reconciledDay !== startReconciled) {
        break;
      }
      const idle =
        result.note === "取引時間外です" ||
        result.note === "今日は売買しません" ||
        result.note === "今日の売買は終わりました";
      if (idle) {
        this.now = nextPrepareTime(this.now, this.config.prepareLeadMinutes) - MINUTE_MS;
      }
    }
    await this.flush();
  }

  /** たまった記録を保存し、通知を送り、状態を書き戻す。 */
  private async flush(): Promise<void> {
    for (const book of this.books.values()) {
      if (book.engine.trades.length) {
        this.pendingTrades.push({ book: book.id, trades: book.engine.trades.splice(0) });
      }
      if (book.engine.daily.length) {
        this.pendingDaily.push({ book: book.id, rows: book.engine.daily.splice(0) });
      }
    }
    this.collectDecisions();
    const records = this.journal.drain();
    this.decisionCursor = 0;
    for (const record of records) {
      if (shouldNotify(record)) {
        this.pendingNotices.push(describeRecord(record));
      }
    }
    this.dehydrate();
    const store = this.deps.store;
    const bars = this.pendingBars.splice(0);
    const trades = this.pendingTrades.splice(0);
    const daily = this.pendingDaily.splice(0);
    try {
      await store.appendJournal(records);
      await store.saveBars(this.config.symbol, bars);
      for (const { book, trades: list } of trades) {
        await store.saveTrades(book, list);
      }
      for (const { book, rows } of daily) {
        await store.saveDaily(book, rows);
      }
      for (const result of this.pendingReconciliations.splice(0)) {
        await store.saveReconciliation(result);
      }
    } catch (error) {
      // 記録の保存に失敗しても、売買の状態は巻き戻さない。
      // oxlint-disable-next-line no-console -- 保存先が使えないときに残せる記録は、ログしかない。
      console.error("記録の保存に失敗しました", messageOf(error));
      this.pendingNotices.push(`記録の保存に失敗しました: ${messageOf(error)}`);
    }
    // デモでは通知を送らない(架空の出来事なので)。
    const notices = this.pendingNotices.splice(0);
    if (this.config.mode !== "demo") {
      for (const notice of notices.slice(0, 10)) {
        await this.deps.notify(`[${this.config.mode}] ${notice}`);
      }
    }
  }

  status(): TraderStatus {
    const state = this.state;
    const now = this.config.mode === "demo" ? this.now : Date.now();
    const { day } = nyDayAndMinute(now);
    const session = state.session?.day === day ? state.session : null;
    let phase: TraderStatus["phase"] = "idle";
    if (session) {
      if (state.finishedDay === day || now >= session.closeMs) {
        phase = "closed";
      } else if (now < session.openMs) {
        phase = "preparing";
      } else if (now >= session.closeMs - this.config.closeLeadMinutes * MINUTE_MS) {
        phase = "closing";
      } else {
        phase = "open";
      }
    }
    const books: Array<BookStatus> = [...this.books.values()].map((book) => {
      const s = book.engine.state;
      const equity = book.engine.equity(state.lastBarClose);
      const sameDay = s.day === day;
      return {
        id: book.id,
        label: BOOK_LABELS[book.id] ?? book.id,
        position: s.position,
        shares: s.shares,
        cash: s.cash,
        equity,
        equityStart: s.equityStart,
        pnlToday: sameDay ? equity - s.equityStart : 0,
        nOrders: sameDay ? s.nOrders : 0,
        lastTarget: sameDay ? s.lastTarget : 0,
        paused: s.paused,
        blocked: sameDay && s.blocked,
        closing: s.closing,
        haltedForDay: sameDay && book.engine.risk.state.haltedForDay,
        stopped: book.engine.risk.state.stopped,
        stopReason: book.engine.risk.state.stopReason,
        peakEquity: book.engine.risk.state.peakEquity,
        maxDrawdown: book.engine.risk.state.maxDrawdown,
        openOrder: s.openOrder
          ? {
              clientOrderId: s.openOrder.clientOrderId,
              qty: s.openOrder.qty,
              reason: s.openOrder.reason,
            }
          : null,
        allowShort: book.params.allowShort,
      };
    });
    return {
      mode: this.config.mode,
      symbol: this.config.symbol,
      now,
      session,
      phase,
      lastBarTs: state.lastBarTs,
      lastBarClose: state.lastBarClose,
      lastTickAt: state.lastTickAt,
      lastNote: state.lastNote,
      books,
      risk: this.config.risk,
    };
  }
}

/** 足が届かなかった分を埋める、直前の終値で動かない足。 */
function filler(ts: number, close: number): StoredBar {
  return { ts, open: close, high: close, low: close, close, volume: 0, filled: true };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const REASON_LABELS: Record<string, string> = {
  daily_loss_limit: "1日の損失の上限に達しました。決済して、今日の新規を止めます",
  max_drawdown: "最大下落の上限に達しました。決済して、解除するまで止めます",
  max_orders_per_day: "1日の注文数の上限に達しました",
  kill_switch: "緊急停止しました",
  consecutive_errors: "発注のエラーが続いたので止めました",
  position_mismatch: "証券会社の建玉と合わないので止めました",
  unflat_at_close: "引けに建玉が残りました(決済の漏れ)",
  data_gap: "足が欠けたので、決済して今日は建てません",
  missing_open: "寄り付きの足が無いので、今日は建てません",
};

/** 通知する出来事。毎分くり返しうるもの(足の遅れなど)は通知しない。 */
const NOTIFY_INCIDENTS = new Set([
  "unflat_at_close",
  "position_mismatch",
  "order_error",
  "carried_position",
  "day_not_finished",
  "stale_data",
  "feed_divergence",
  "tick_error",
  "control_error",
  "catch_up",
]);

function shouldNotify(record: JournalRecord): boolean {
  if (record.kind === "risk") {
    return true;
  }
  return record.kind === "incident" && NOTIFY_INCIDENTS.has(String(record.fields.type));
}

function describeRecord(record: JournalRecord): string {
  const key = String(record.fields.reason ?? record.fields.type ?? record.kind);
  const label = REASON_LABELS[key] ?? key;
  const detail = record.fields.message ? `(${String(record.fields.message)})` : "";
  return `${BOOK_LABELS[record.book] ?? record.book}: ${label}${detail}`;
}

/** now より後の、最初の「寄り付きの lead 分前」の時刻。 */
export function nextPrepareTime(now: number, leadMinutes: number): number {
  let { day } = nyDayAndMinute(now);
  if (!isTradingDay(day) || now >= sessionOpenUtcMs(day) - leadMinutes * MINUTE_MS) {
    day = nextTradingDay(day);
  }
  return sessionOpenUtcMs(day) - leadMinutes * MINUTE_MS;
}

/** デモを始める仮の時刻。直近の取引日の、準備が始まる少し前。 */
export function defaultDemoStart(realNow: number, leadMinutes: number): number {
  let { day } = nyDayAndMinute(realNow);
  day = addDays(day, -1);
  while (!isTradingDay(day)) {
    day = addDays(day, -1);
  }
  return sessionOpenUtcMs(day) - (leadMinutes + 1) * MINUTE_MS;
}
