import { describe, expect, it } from "vite-plus/test";
import { readBarsFile } from "../cli/io";
import { AlpacaClient } from "../src/core/alpaca/client";
import { MockAlpaca } from "../src/core/alpaca/mock";
import { toSessionSeries } from "../src/core/bars";
import type { Bar } from "../src/core/bars";
import { AlpacaBroker } from "../src/core/broker/alpaca";
import { SimBroker } from "../src/core/broker/sim";
import { PAPER_COST, ZERO_COST } from "../src/core/cost";
import { TradingEngine } from "../src/core/engine";
import { MemoryJournal } from "../src/core/journal";
import { replay } from "../src/core/replay";
import { DISABLED_RISK_LIMITS, RiskManager } from "../src/core/risk";
import { computeTargets } from "../src/core/signals";
import { DEFAULT_PARAMS, IntradayMomentum } from "../src/core/strategy/intraday-momentum";
import type { Strategy } from "../src/core/strategy/types";
import { MINUTE_MS, sessionOpenUtcMs, sessionPosition } from "../src/core/time";
import { backtestRange } from "../src/core/validation";
import { afterBar, barSourceOf, barsOfDay } from "./helpers";

const bars = readBarsFile("tests/fixtures/trend60.bars.csv.gz");
const session = toSessionSeries(bars);

/** 決めた分に決めた向きを返すだけの戦略。 */
class ScriptStrategy implements Strategy<null> {
  readonly name = "script";
  private target = 0;
  constructor(private readonly script: Record<number, number>) {}
  onBar(bar: Bar): number {
    const position = sessionPosition(bar.ts);
    if (!position) {
      return this.target;
    }
    if (position.minute === 0) {
      this.target = 0;
    }
    const next = this.script[position.minute];
    if (next !== undefined) {
      this.target = next;
    }
    return this.target;
  }
  isDecision(minute: number): boolean {
    return minute in this.script;
  }
  diagnostics() {
    return { sigma: null, upper: null, lower: null, vwap: null };
  }
  snapshot() {
    return null;
  }
  restore() {}
}

/** 始値 100 から毎分 step ずつ動く1日分の足。 */
function linearDay(day: number, steps: Array<number>): Array<Bar> {
  const open = sessionOpenUtcMs(day);
  let price = 100;
  return steps.map((step, i) => {
    const bar = {
      ts: open + i * MINUTE_MS,
      open: price,
      high: Math.max(price, price + step),
      low: Math.min(price, price + step),
      close: price + step,
      volume: 1000,
    };
    price += step;
    return bar;
  });
}

function simEngine(strategy: Strategy, risk = new RiskManager(DISABLED_RISK_LIMITS)) {
  const journal = new MemoryJournal();
  const engine = new TradingEngine(
    { bookId: "t", symbol: "SPY", capital: 100_000 },
    { strategy, broker: new SimBroker(ZERO_COST), risk, journal },
  );
  return { engine, journal };
}

describe("足の再生とバックテストの一致(仕組みの確認)", () => {
  for (const allowShort of [true, false]) {
    it(`制限なしの再生が、バックテストの日次損益と一致する(売り${allowShort ? "あり" : "なし"})`, async () => {
      const params = { ...DEFAULT_PARAMS, allowShort };
      const start = session.days[20]!.day;
      const engine = new TradingEngine(
        { bookId: "replay", symbol: "SPY", capital: 100_000 },
        {
          strategy: new IntradayMomentum(params),
          broker: new SimBroker(PAPER_COST),
          risk: new RiskManager(DISABLED_RISK_LIMITS),
        },
      );
      await replay(session, engine, { start, warmupDays: 20 });
      const targets = computeTargets(session, new IntradayMomentum(params));
      const expected = backtestRange(session, targets, PAPER_COST, start, null);
      expect(engine.daily.length).toBe(expected.daily.length);
      engine.daily.forEach((row, i) => {
        const want = expected.daily[i]!;
        expect(row.day).toBe(want.day);
        expect(row.nOrders).toBe(want.nOrders);
        expect(Math.abs(row.pnl - want.pnl)).toBeLessThan(1e-6);
        expect(Math.abs(row.equityEnd - want.equityEnd)).toBeLessThan(1e-6);
      });
      expect(engine.trades.length).toBe(expected.trades.length);
      engine.trades.forEach((trade, i) => {
        const want = expected.trades[i]!;
        expect(trade.entryTs).toBe(want.entryTs);
        expect(trade.exitTs).toBe(want.exitTs);
        expect(trade.side).toBe(want.side);
        expect(Math.abs(trade.pnl - want.pnl)).toBeLessThan(1e-6);
      });
      expect(engine.trades.length).toBeGreaterThan(10);
      expect(engine.state.position).toBe(0);
      // 想定どおりの価格で約定するので、ずれは手数料のないスリッページの分だけになる。
      const slippage = engine.daily.reduce((sum, row) => sum + row.slippageCost, 0);
      expect(slippage).toBeGreaterThan(0);
    });
  }

  it("途中で状態を保存して戻しても、同じ結果になる", async () => {
    const start = session.days[20]!.day;
    const build = () => {
      const strategy = new IntradayMomentum(DEFAULT_PARAMS);
      const broker = new SimBroker(PAPER_COST);
      const engine = new TradingEngine(
        { bookId: "r", symbol: "SPY", capital: 100_000 },
        { strategy, broker, risk: new RiskManager(DISABLED_RISK_LIMITS) },
      );
      return { strategy, broker, engine };
    };
    const whole = build();
    await replay(session, whole.engine, { start, warmupDays: 20 });

    const a = build();
    const warm = session.days.slice(0, 20);
    for (const d of warm) {
      for (const bar of barsOfDay(session, session.days.indexOf(d))) {
        a.engine.warmup(bar);
      }
    }
    const cutDay = 33;
    let saved: string | null = null;
    const daily = [];
    let current = a;
    for (let d = 20; d < session.days.length; d++) {
      const dayBars = barsOfDay(session, d);
      for (let i = 0; i < dayBars.length; i++) {
        if (d === cutDay && i === 250 && saved === null) {
          saved = JSON.stringify({
            engine: current.engine.snapshot(),
            strategy: current.strategy.snapshot(),
            broker: current.broker.snapshot(),
          });
          daily.push(...current.engine.daily);
          const next = build();
          const state = JSON.parse(saved);
          next.strategy.restore(state.strategy);
          next.broker.restore(state.broker);
          next.engine.restore(state.engine);
          current = next;
        }
        await current.engine.onBar(dayBars[i]!);
      }
    }
    daily.push(...current.engine.daily);
    expect(daily.map((row) => row.pnl)).toEqual(whole.engine.daily.map((row) => row.pnl));
  });
});

describe("エンジンの基本動作", () => {
  it("次の足の始値で建て、引けの終値で決済する", async () => {
    const { engine, journal } = simEngine(new ScriptStrategy({ 1: 1 }));
    const day = linearDay(20240102, Array(390).fill(0.01));
    for (const bar of day) {
      await engine.onBar(bar);
    }
    const fills = journal.records.filter((r) => r.kind === "fill");
    expect(fills.length).toBe(2);
    // 1分目の足の終値で判断 → 2分目の足の始値(100.02)で買い。
    expect(fills[0]!.fields.price).toBeCloseTo(100.02, 10);
    expect(fills[0]!.ts).toBe(day[2]!.ts);
    expect(fills[0]!.fields.qty).toBe(1000);
    expect(fills[1]!.fields.price).toBeCloseTo(103.9, 10);
    expect(fills[1]!.fields.reason).toBe("close");
    expect(engine.daily[0]!.pnl).toBeCloseTo(1000 * (103.9 - 100.02), 6);
    expect(engine.trades[0]).toMatchObject({ side: 1, qty: 1000 });
    expect(engine.state.dayFinished).toBe(true);
    expect(journal.records.at(-1)!.kind).toBe("day_end");
  });

  it("反転では決済と新規建ての取引を分けて記録する", async () => {
    const { engine } = simEngine(new ScriptStrategy({ 1: 1, 10: -1, 20: 0 }));
    for (const bar of linearDay(20240102, Array(390).fill(0.01))) {
      await engine.onBar(bar);
    }
    expect(engine.trades.map((t) => [t.side, t.qty])).toEqual([
      [1, 1000],
      [-1, 1000],
    ]);
    expect(engine.daily[0]!.nOrders).toBe(3);
    expect(engine.trades[0]!.pnl).toBeCloseTo(1000 * 0.09, 6);
    expect(engine.trades[1]!.pnl).toBeCloseTo(-1000 * 0.1, 6);
  });

  it("同じ足や古い足は二度処理しない", async () => {
    const { engine, journal } = simEngine(new ScriptStrategy({ 1: 1 }));
    const day = linearDay(20240102, Array(390).fill(0.01));
    for (const bar of day.slice(0, 5)) {
      await engine.onBar(bar);
    }
    await engine.onBar(day[4]!);
    await engine.onBar(day[2]!);
    expect(journal.records.filter((r) => r.kind === "risk")).toEqual([]);
    expect(engine.state.minute).toBe(4);
  });

  it("時間外の足は無視する", async () => {
    const { engine } = simEngine(new ScriptStrategy({ 1: 1 }));
    await engine.onBar({
      ts: Date.UTC(2024, 0, 2, 12),
      open: 1,
      high: 1,
      low: 1,
      close: 1,
      volume: 1,
    });
    expect(engine.state.day).toBeNull();
  });
});

describe("データの欠け", () => {
  it("足が欠けたら決済し、その日は建てない", async () => {
    const { engine, journal } = simEngine(new ScriptStrategy({ 1: 1, 100: 1 }));
    const day = linearDay(20240102, Array(390).fill(0.01));
    for (const bar of day) {
      const minute = sessionPosition(bar.ts)!.minute;
      if (minute === 50) {
        continue;
      }
      await engine.onBar(bar);
    }
    const risks = journal.records.filter((r) => r.kind === "risk");
    expect(risks.map((r) => r.fields.reason)).toEqual(["data_gap"]);
    const fills = journal.records.filter((r) => r.kind === "fill");
    expect(fills.length).toBe(2);
    expect(fills[1]!.fields.reason).toBe("data_gap");
    expect(fills[1]!.ts).toBe(day[52]!.ts);
    expect(engine.state.position).toBe(0);
    expect(engine.state.blocked).toBe(true);
  });

  it("寄り付きの足がなければ、その日は建てない", async () => {
    const { engine, journal } = simEngine(new ScriptStrategy({ 5: 1 }));
    for (const bar of linearDay(20240102, Array(390).fill(0.01)).slice(3)) {
      await engine.onBar(bar);
    }
    expect(journal.records.filter((r) => r.kind === "fill").length).toBe(0);
    expect(journal.records.find((r) => r.kind === "risk")!.fields.reason).toBe("missing_open");
    // 翌日は建てられる。
    for (const bar of linearDay(20240103, Array(390).fill(0.01))) {
      await engine.onBar(bar);
    }
    expect(journal.records.filter((r) => r.kind === "fill").length).toBe(2);
  });
});

describe("リスクの制御", () => {
  const falling = [...Array(30).fill(0), ...Array(360).fill(-0.02)];

  it("1日の損失の上限で決済し、その日の新規注文を止める", async () => {
    const risk = new RiskManager({ ...DISABLED_RISK_LIMITS, dailyLossPct: 0.01 });
    const { engine, journal } = simEngine(new ScriptStrategy({ 1: 1, 200: 1 }), risk);
    for (const bar of linearDay(20240102, falling)) {
      await engine.onBar(bar);
    }
    const event = journal.records.find((r) => r.kind === "risk")!;
    expect(event.fields.reason).toBe("daily_loss_limit");
    const fills = journal.records.filter((r) => r.kind === "fill");
    expect(fills.length).toBe(2);
    expect(fills[1]!.fields.reason).toBe("risk");
    // 1000株で 1% = $1000 の損 → 終値が 99.00 以下になった足の、次の足の始値で決済。
    const exit = fills[1]!.fields.price as number;
    expect(exit).toBeLessThanOrEqual(99.0 + 1e-9);
    expect(exit).toBeGreaterThan(98.95);
    expect(engine.daily[0]!.pnl).toBeCloseTo(1000 * (exit - 100), 6);
    expect(risk.state.haltedForDay).toBe(true);
    expect(risk.state.stopped).toBe(false);
    // 翌日は再開する。
    for (const bar of linearDay(20240103, Array(390).fill(0))) {
      await engine.onBar(bar);
    }
    expect(journal.records.filter((r) => r.kind === "fill").length).toBe(4);
  });

  it("最大下落で止まると、解除するまで翌日も建てない", async () => {
    const risk = new RiskManager({ ...DISABLED_RISK_LIMITS, maxDrawdownPct: 0.02 });
    const { engine, journal } = simEngine(new ScriptStrategy({ 1: 1 }), risk);
    for (const bar of linearDay(20240102, falling)) {
      await engine.onBar(bar);
    }
    expect(risk.state.stopped).toBe(true);
    expect(risk.state.stopReason).toBe("max_drawdown");
    const fillsDay1 = journal.records.filter((r) => r.kind === "fill").length;
    for (const bar of linearDay(20240103, Array(390).fill(0.01))) {
      await engine.onBar(bar);
    }
    expect(journal.records.filter((r) => r.kind === "fill").length).toBe(fillsDay1);
    expect(engine.resetStop(0)).toBe(true);
    for (const bar of linearDay(20240104, Array(390).fill(0.01))) {
      await engine.onBar(bar);
    }
    expect(journal.records.filter((r) => r.kind === "fill").length).toBe(fillsDay1 + 2);
  });

  it("注文数の上限に達したら、決済の注文だけを出す", async () => {
    const risk = new RiskManager({ ...DISABLED_RISK_LIMITS, maxOrdersPerDay: 2 });
    const { engine, journal } = simEngine(new ScriptStrategy({ 1: 1, 10: 0, 20: 1, 30: 0 }), risk);
    for (const bar of linearDay(20240102, Array(390).fill(0.01))) {
      await engine.onBar(bar);
    }
    expect(journal.records.filter((r) => r.kind === "order").length).toBe(2);
    expect(journal.records.find((r) => r.kind === "risk")!.fields.reason).toBe(
      "max_orders_per_day",
    );
    expect(engine.state.position).toBe(0);
  });

  it("緊急停止ですぐ決済し、建玉があるうちは解除できない", async () => {
    const { engine, journal } = simEngine(new ScriptStrategy({ 1: 1 }), new RiskManager());
    const day = linearDay(20240102, Array(390).fill(0.001));
    for (const bar of day.slice(0, 10)) {
      await engine.onBar(bar);
    }
    expect(engine.state.position).toBe(1000);
    expect(engine.resetStop(0)).toBe(false);
    await engine.kill(day[9]!.ts + MINUTE_MS);
    expect(engine.state.position).toBe(0);
    expect(engine.risk.state.stopReason).toBe("kill_switch");
    for (const bar of day.slice(10)) {
      await engine.onBar(bar);
    }
    expect(journal.records.filter((r) => r.kind === "fill").length).toBe(2);
    expect(engine.resetStop(0)).toBe(true);
    expect(engine.risk.halted).toBe(false);
  });

  it("新規停止では持っている建玉を残し、全決済では決済する", async () => {
    const { engine, journal } = simEngine(new ScriptStrategy({ 1: 1, 100: 0, 150: 1 }));
    const day = linearDay(20240102, Array(390).fill(0.001));
    for (const bar of day.slice(0, 50)) {
      await engine.onBar(bar);
    }
    engine.pause(day[49]!.ts);
    for (const bar of day.slice(50, 90)) {
      await engine.onBar(bar);
    }
    expect(engine.state.position).toBe(1000);
    for (const bar of day.slice(90, 200)) {
      await engine.onBar(bar);
    }
    // 戦略が手仕舞ったあと、新規停止中は建て直さない。
    expect(engine.state.position).toBe(0);
    engine.resume(day[199]!.ts);
    for (const bar of day.slice(200, 210)) {
      await engine.onBar(bar);
    }
    expect(engine.state.position).toBe(1000);
    await engine.flatten(day[209]!.ts);
    expect(engine.state.position).toBe(0);
    expect(engine.state.paused).toBe(true);
    for (const bar of day.slice(210)) {
      await engine.onBar(bar);
    }
    expect(journal.records.filter((r) => r.kind === "fill").length).toBe(4);
  });

  it("制限の値を検査する", () => {
    expect(() => new RiskManager({ ...DISABLED_RISK_LIMITS, dailyLossPct: -1 })).toThrow();
    expect(() => new RiskManager({ ...DISABLED_RISK_LIMITS, maxOrdersPerDay: 1.5 })).toThrow();
  });
});

describe("Alpaca(モック)につないだエンジン", () => {
  function setup(
    script: Record<number, number>,
    options: { fillDelayMs?: number; quoteFeed?: "iex" } = {},
  ) {
    let now = 0;
    const source = barSourceOf(session);
    const mock = new MockAlpaca({
      now: () => now,
      barSource: source,
      halfSpread: 0.01,
      fillDelayMs: options.fillDelayMs ?? 0,
      expectKeyId: "key",
    });
    const client = new AlpacaClient({
      keyId: "key",
      secretKey: "secret",
      fetch: mock.fetch,
      sleep: async () => {},
      maxAttempts: 2,
    });
    const journal = new MemoryJournal();
    const engine = new TradingEngine(
      {
        bookId: "paper",
        symbol: "SPY",
        capital: 100_000,
        closeOnLastBar: false,
        splitReversals: true,
      },
      {
        strategy: new ScriptStrategy(script),
        broker: new AlpacaBroker(client, {
          sleep: async () => {},
          settlePolls: 1,
          quoteFeed: options.quoteFeed,
          now: () => now,
        }),
        risk: new RiskManager({ ...DISABLED_RISK_LIMITS, maxConsecutiveErrors: 3 }),
        journal,
      },
    );
    const run = async (dayBars: Array<Bar>, from = 0, to = dayBars.length) => {
      for (const bar of dayBars.slice(from, to)) {
        now = afterBar(bar);
        await engine.onBar(bar);
      }
    };
    return { mock, engine, journal, run, setNow: (ms: number) => (now = ms), now: () => now };
  }
  const day = barsOfDay(session, 25);

  it("発注・約定・引けの決済まで通り、スリッページを記録する", async () => {
    const { mock, engine, journal, run, setNow } = setup({ 1: 1 });
    await run(day, 0, 388);
    expect(mock.positionOf("SPY")).toBe(engine.state.shares);
    expect(engine.state.position).toBe(engine.state.shares);
    setNow(afterBar(day[387]!));
    await engine.beginClose(afterBar(day[387]!));
    expect(mock.positionOf("SPY")).toBe(0);
    setNow(afterBar(day[389]!));
    await engine.finishDay(afterBar(day[389]!));
    expect(engine.daily.length).toBe(1);
    expect(engine.risk.state.stopped).toBe(false);
    const fills = journal.records.filter((r) => r.kind === "fill");
    expect(fills.length).toBe(2);
    // モックは次の足の始値 + 気配の幅の半分で約定させる。
    expect(fills[0]!.fields.price).toBeCloseTo(day[2]!.open + 0.01, 10);
    const orders = mock.requests.filter((r) => r.method === "POST");
    expect((orders[0]!.body as { client_order_id: string }).client_order_id).toBe(
      `paper-${session.days[25]!.day}-1`,
    );
  });

  it("約定が遅れても、次の足で取り込む", async () => {
    const { engine, journal, run } = setup({ 1: 1 }, { fillDelayMs: 30_000 });
    await run(day, 0, 2);
    expect(engine.state.openOrder).not.toBeNull();
    expect(engine.state.position).toBe(0);
    await run(day, 2, 4);
    expect(engine.state.openOrder).toBeNull();
    expect(engine.state.position).toBe(engine.state.shares);
    const fill = journal.records.find((r) => r.kind === "fill")!;
    expect(fill.fields.refPrice).toBe(day[2]!.open);
    expect(fill.fields.slippagePerShare as number).toBeCloseTo(
      (fill.fields.price as number) - day[2]!.open,
      10,
    );
  });

  it("気配を取る設定なら、発注直前の仲値を基準にして、スリッページは気配の幅の半分になる", async () => {
    const { mock, journal, run } = setup({ 1: 1, 10: -1 }, { quoteFeed: "iex" });
    await run(day, 0, 12);
    const fills = journal.records.filter((r) => r.kind === "fill");
    // 買い(新規)・売り(決済)・売り(新規)。
    expect(fills.length).toBe(3);
    for (const fill of fills) {
      expect(fill.fields.refSource).toBe("quote");
      expect(fill.fields.slippagePerShare as number).toBeCloseTo(0.01, 10);
      const price = fill.fields.price as number;
      const qty = fill.fields.qty as number;
      expect(fill.fields.refPrice as number).toBeCloseTo(price - Math.sign(qty) * 0.01, 10);
    }
    expect(fills.some((f) => (f.fields.qty as number) > 0)).toBe(true);
    expect(fills.some((f) => (f.fields.qty as number) < 0)).toBe(true);
    const quoteRequests = mock.requests.filter((r) => r.path.endsWith("/quotes/latest"));
    expect(quoteRequests.length).toBe(3);
  });

  it("気配が取れなくても発注は通り、基準は今までの決め方になる", async () => {
    const { mock, engine, journal, run } = setup({ 1: 1 }, { quoteFeed: "iex" });
    mock.failNext((method, path) => method === "GET" && path.endsWith("/quotes/latest"), 500, 10);
    await run(day, 0, 4);
    expect(engine.state.position).toBe(engine.state.shares);
    expect(mock.positionOf("SPY")).toBe(engine.state.shares);
    const fill = journal.records.find((r) => r.kind === "fill")!;
    expect(fill.fields.refSource).not.toBe("quote");
    expect(fill.fields.refSource).toBe("last_close");
    expect(fill.fields.refPrice).toBe(day[1]!.close);
  });

  it("気配を取る設定がなければ、気配のリクエストを出さない", async () => {
    const { mock, journal, run } = setup({ 1: 1 });
    await run(day, 0, 4);
    expect(mock.requests.some((r) => r.path.includes("/quotes/"))).toBe(false);
    const fill = journal.records.find((r) => r.kind === "fill")!;
    expect(fill.fields.refSource).toBe("last_close");
  });

  it("反転は決済と新規建ての2つの注文に分ける", async () => {
    const { mock, engine, run } = setup({ 1: 1, 10: -1 });
    await run(day, 0, 12);
    expect(mock.positionOf("SPY")).toBe(-engine.state.shares);
    const orders = mock.requests
      .filter((r) => r.method === "POST")
      .map((r) => r.body as { qty: string; side: string });
    expect(orders.map((o) => o.side)).toEqual(["buy", "sell", "sell"]);
    expect(orders[1]!.qty).toBe(String(engine.state.shares));
  });

  it("応答が途切れた発注は再送せず、受付を確かめる", async () => {
    const { mock, engine, journal, run } = setup({ 1: 1 });
    // 発注は届いて受け付けられたが、応答だけが途切れた場合。
    const original = mock.fetch;
    let dropped = false;
    const flaky = async (input: string, init?: RequestInit) => {
      const response = await original(input, init);
      if (!dropped && init?.method === "POST") {
        dropped = true;
        throw new TypeError("connection reset");
      }
      return response;
    };
    (engine.broker as unknown as { client: { fetchImpl: typeof flaky } }).client.fetchImpl = flaky;
    await run(day, 0, 2);
    expect(engine.state.openOrder?.uncertain).toBe(true);
    await run(day, 2, 5);
    expect(mock.requests.filter((r) => r.method === "POST").length).toBe(1);
    expect(engine.state.position).toBe(engine.state.shares);
    expect(mock.positionOf("SPY")).toBe(engine.state.shares);
    expect(journal.records.some((r) => r.fields.type === "order_error")).toBe(true);
  });

  it("受け付けられなかった発注は、次の足で確かめてから出し直す", async () => {
    const { mock, engine, journal, run } = setup({ 1: 1 });
    mock.failNext((method, path) => method === "POST" && path === "/v2/orders", "network");
    await run(day, 0, 2);
    expect(engine.state.openOrder?.uncertain).toBe(true);
    await run(day, 2, 3);
    expect(journal.records.some((r) => r.fields.status === "not_accepted")).toBe(true);
    await run(day, 3, 5);
    expect(engine.state.position).toBe(engine.state.shares);
    expect(mock.positionOf("SPY")).toBe(engine.state.shares);
  });

  it("拒否が続いたら止める", async () => {
    const { mock, engine, run } = setup({ 1: 1 });
    mock.failNext((method, path) => method === "POST" && path === "/v2/orders", 403, 10);
    await run(day, 0, 10);
    expect(engine.risk.state.stopReason).toBe("consecutive_errors");
    expect(mock.requests.filter((r) => r.method === "POST").length).toBe(3);
    expect(engine.state.position).toBe(0);
  });

  it("証券会社の建玉と2回続けて合わなければ、証券会社を正として決済して止める", async () => {
    const { mock, engine, journal, run } = setup({ 1: 1 });
    await run(day, 0, 5);
    const shares = engine.state.shares;
    mock.forcePosition("SPY", shares + 7);
    await run(day, 5, 6);
    expect(engine.state.mismatches).toBe(1);
    expect(engine.risk.state.stopped).toBe(false);
    await run(day, 6, 8);
    expect(engine.risk.state.stopReason).toBe("position_mismatch");
    expect(mock.positionOf("SPY")).toBe(0);
    expect(engine.state.position).toBe(0);
    expect(journal.records.filter((r) => r.fields.type === "position_mismatch").length).toBe(2);
  });

  it("引けに建玉が残っていたら、決済の漏れとして止める", async () => {
    const { mock, engine, journal, run, setNow } = setup({ 1: 1 });
    await run(day, 0, 388);
    mock.failNext((method, path) => method === "POST" && path === "/v2/orders", 500, 10);
    await engine.beginClose(afterBar(day[387]!));
    setNow(afterBar(day[389]!));
    await engine.finishDay(afterBar(day[389]!));
    expect(journal.records.some((r) => r.fields.type === "unflat_at_close")).toBe(true);
    expect(engine.risk.state.stopped).toBe(true);
  });

  it("不正な気配(逆転・0・幅が広い)は基準にしない", async () => {
    const quotes = [
      { bp: 100.2, ap: 100.1 },
      { bp: 0, ap: 100 },
      { bp: 100, ap: 0 },
      { bp: 100, ap: 102 },
      { bp: 100, ap: 100.5 },
    ];
    let i = 0;
    const fetchStub = async () =>
      new Response(
        JSON.stringify({ symbol: "SPY", quote: { t: "2026-01-02T15:00:00Z", ...quotes[i++]! } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    const client = new AlpacaClient({ keyId: "key", secretKey: "s", fetch: fetchStub });
    const broker = new AlpacaBroker(client, {
      quoteFeed: "iex",
      now: () => Date.parse("2026-01-02T15:00:00Z"),
    });
    expect(await broker.referencePrice("SPY")).toBeNull();
    expect(await broker.referencePrice("SPY")).toBeNull();
    expect(await broker.referencePrice("SPY")).toBeNull();
    expect(await broker.referencePrice("SPY")).toBeNull();
    expect(await broker.referencePrice("SPY")).toBeCloseTo(100.25, 10);
    // quote がない・404 は null。
    const empty = new AlpacaClient({
      fetch: async () => new Response("{}", { status: 200 }),
    });
    expect(await empty.getLatestQuote("SPY", "iex")).toBeNull();
    const notFound = new AlpacaClient({
      fetch: async () => new Response("{}", { status: 404 }),
    });
    expect(await notFound.getLatestQuote("SPY", "iex")).toBeNull();
  });

  it("気配の時刻が古すぎる・欠けている・読めない・先すぎるときは基準にしない", async () => {
    const base = Date.parse("2026-01-02T15:00:00Z");
    const iso = (offsetMs: number) => new Date(base + offsetMs).toISOString();
    const cases: Array<{ t: unknown; expected: number | null }> = [
      { t: iso(-9_000), expected: 100.25 },
      { t: iso(-11_000), expected: null },
      { t: undefined, expected: null },
      { t: "読めない時刻", expected: null },
      { t: iso(4_000), expected: 100.25 },
      { t: iso(6_000), expected: null },
    ];
    for (const { t, expected } of cases) {
      const fetchStub = async () =>
        new Response(JSON.stringify({ symbol: "SPY", quote: { t, bp: 100, ap: 100.5 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      const client = new AlpacaClient({ keyId: "key", secretKey: "s", fetch: fetchStub });
      const broker = new AlpacaBroker(client, { quoteFeed: "iex", now: () => base });
      const price = await broker.referencePrice("SPY");
      if (expected === null) {
        expect(price).toBeNull();
      } else {
        expect(price).toBeCloseTo(expected, 10);
      }
    }
  });

  it("気配の取得が 429・500 でも再試行せず、待たずに null を返す", async () => {
    for (const [status, headers] of [
      [429, { "retry-after": "30" }],
      [500, {}],
    ] as const) {
      let fetchCalls = 0;
      let sleepCalls = 0;
      const client = new AlpacaClient({
        keyId: "key",
        secretKey: "s",
        fetch: async () => {
          fetchCalls++;
          return new Response("{}", { status, headers });
        },
        sleep: async () => {
          sleepCalls++;
        },
      });
      const broker = new AlpacaBroker(client, { quoteFeed: "iex" });
      expect(await broker.referencePrice("SPY")).toBeNull();
      expect(fetchCalls).toBe(1);
      expect(sleepCalls).toBe(0);
    }
  });

  it("同じ注文番号は二重に受け付けられず、前の注文が返る", async () => {
    const { mock, setNow } = setup({});
    setNow(afterBar(day[5]!));
    const client = new AlpacaClient({ keyId: "key", secretKey: "s", fetch: mock.fetch });
    const broker = new AlpacaBroker(client, { sleep: async () => {} });
    const request = {
      clientOrderId: "dup-1",
      symbol: "SPY",
      qty: 10,
      reason: "t",
      ts: 0,
      immediate: false,
    };
    const first = await broker.submit(request);
    const second = await broker.submit(request);
    expect(second.brokerOrderId).toBe(first.brokerOrderId);
    expect(mock.positionOf("SPY")).toBe(10);
    expect(await broker.position("SPY")).toBe(10);
    expect(await broker.position("QQQ")).toBe(0);
    expect(await broker.getOrder("nope")).toBeNull();
  });
});
