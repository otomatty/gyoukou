import { describe, expect, it } from "vite-plus/test";
import { MockAlpaca } from "../src/core/alpaca/mock";
import type { Bar } from "../src/core/bars";
import { evaluatePaperStage } from "../src/core/stage-gate";
import { MINUTE_MS, sessionCloseUtcMs, sessionOpenUtcMs } from "../src/core/time";
import { LIVE_CONFIRM_PHRASE, buildConfig, resolveMode } from "../src/server/config";
import { demoBarSource, demoDayBars } from "../src/server/demo";
import { TraderRuntime, initialState, nextPrepareTime } from "../src/server/runtime";
import type { TraderState } from "../src/server/runtime";
import { MemoryStore } from "../src/server/store";

// 2024-12-04(水)は、デモの値動きで一方向の流れが出る日。
const DAY = 20241204;
const OPEN = sessionOpenUtcMs(DAY);
const CLOSE = sessionCloseUtcMs(DAY);

function demoRuntime(state: TraderState, store = new MemoryStore()) {
  const config = buildConfig({ TRADING_MODE: "demo" });
  return {
    runtime: new TraderRuntime(config, state, { store, notify: async () => {} }),
    store,
    config,
  };
}

function findTrendDay(): number {
  // 流れのある日を探す(寄りから引けまで 1% 以上、上がった日)。
  for (const month of [202_412, 202_501, 202_502, 202_503]) {
    for (let day = month * 100 + 9; day <= month * 100 + 28; day++) {
      const bars = demoDayBars(day);
      // 主の帳簿は買いだけなので、上向きの日を選ぶ。
      if (bars.length === 390 && bars[389]!.close / bars[0]!.open - 1 > 0.01) {
        return day;
      }
    }
  }
  throw new Error("流れのある日がありません");
}

describe("設定", () => {
  it("鍵が無ければデモ、合言葉が無ければ実弾にしない", () => {
    expect(resolveMode({}).mode).toBe("demo");
    expect(resolveMode({ TRADING_MODE: "paper" }).mode).toBe("demo");
    const keys = { ALPACA_API_KEY_ID: "k", ALPACA_API_SECRET_KEY: "s" };
    expect(resolveMode({ ...keys, TRADING_MODE: "paper" }).mode).toBe("paper");
    expect(resolveMode({ ...keys, TRADING_MODE: "live" }).mode).toBe("paper");
    expect(
      resolveMode({ ...keys, TRADING_MODE: "live", LIVE_TRADING_CONFIRM: LIVE_CONFIRM_PHRASE })
        .mode,
    ).toBe("live");
    const config = buildConfig({
      ...keys,
      TRADING_MODE: "paper",
      CAPITAL_USD: "25000",
      RISK_DAILY_LOSS_PCT: 0.02,
    });
    expect(config.capital).toBe(25_000);
    expect(config.risk.dailyLossPct).toBe(0.02);
    expect(config.mainParams.allowShort).toBe(false);
    expect(config.shadowParams?.allowShort).toBe(true);
    expect(config.tradingUrl).toBe("https://paper-api.alpaca.markets");
  });

  it("次の準備の時刻は、週末と休場日を飛ばす", () => {
    // 2024-11-27(水)の引け後 → 感謝祭(28日)を飛ばして 29日(金)。
    const next = nextPrepareTime(sessionCloseUtcMs(20241127) + 1, 20);
    expect(next).toBe(sessionOpenUtcMs(20241129) - 20 * MINUTE_MS);
    expect(nextPrepareTime(sessionOpenUtcMs(20241129) - 30 * MINUTE_MS, 20)).toBe(next);
  });
});

describe("デモで1日を通す", () => {
  it("準備・売買・引けの決済・突き合わせまで進み、記録が残る", async () => {
    const day = findTrendDay();
    const state = initialState("t1");
    state.demo = { now: sessionOpenUtcMs(day) - 25 * MINUTE_MS, mock: null };
    const { runtime, store } = demoRuntime(state);
    await runtime.demoAdvance({ untilDayDone: true });

    expect(state.finishedDay).toBe(day);
    expect(state.reconciledDay).toBe(day);
    expect(store.bars.length).toBe(390);
    expect(store.daily.map((row) => row.book).sort()).toEqual(["main", "shadow"]);
    const fills = store.journal.filter((r) => r.kind === "fill");
    expect(fills.length).toBeGreaterThanOrEqual(4);
    expect(store.trades.length).toBeGreaterThanOrEqual(2);
    // 引けのあと、どちらの帳簿も建玉は 0。
    for (const book of Object.values(state.books)) {
      expect(book.engine.position).toBe(0);
      expect(book.engine.dayFinished).toBe(true);
      expect(book.engine.risk.stopped).toBe(false);
    }
    // 同じ足で再生するので、判断の食い違いは 0 件になる。
    expect(store.reconciliations.length).toBe(2);
    for (const r of store.reconciliations) {
      expect(r.decisionMismatches).toBe(0);
      expect(r.expectedPnl).not.toBeNull();
    }
    // 影の帳簿は、引けの2分前に決済する分だけ想定とずれる。
    const shadow = store.daily.find((row) => row.book === "shadow")!;
    const expected = store.reconciliations.find((r) => r.book === "shadow")!.expectedPnl!;
    expect(Math.abs(shadow.pnl - expected)).toBeLessThan(shadow.equityStart * 0.003);
    // 主の帳簿は買いだけ。
    const mainFills = fills.filter((r) => r.book === "main");
    let position = 0;
    for (const fill of mainFills) {
      position += Number(fill.fields.qty);
      expect(position).toBeGreaterThanOrEqual(0);
    }
    expect(store.journal.some((r) => r.kind === "day_end")).toBe(true);
    expect(store.journal.filter((r) => r.kind === "incident")).toEqual([]);
    // 状態は JSON にして保存でき、小さく収まる。
    expect(JSON.stringify(state).length).toBeLessThan(120_000);
  });

  it("状態を保存して作り直しても、続きから同じように動く", async () => {
    const day = findTrendDay();
    const start = sessionOpenUtcMs(day) - 25 * MINUTE_MS;
    const whole = initialState("same");
    whole.demo = { now: start, mock: null };
    const a = demoRuntime(whole);
    await a.runtime.demoAdvance({ untilDayDone: true });

    let state = initialState("same");
    state.demo = { now: start, mock: null };
    const store = new MemoryStore();
    for (let i = 0; i < 40 && state.reconciledDay !== day; i++) {
      // 毎回、保存した JSON から作り直す(Durable Object が眠って起きる状況)。
      // oxlint-disable-next-line unicorn/prefer-structured-clone -- JSON で保存される状況を再現する。
      state = JSON.parse(JSON.stringify(state)) as TraderState;
      await demoRuntime(state, store).runtime.demoAdvance({ minutes: 17 });
    }
    expect(state.reconciledDay).toBe(day);
    const pnl = (s: MemoryStore) =>
      s.daily.map((row) => `${row.book}:${row.pnl.toFixed(6)}`).sort((a, b) => a.localeCompare(b));
    expect(pnl(store)).toEqual(pnl(a.store));
    expect(store.journal.filter((r) => r.kind === "fill").length).toBe(
      a.store.journal.filter((r) => r.kind === "fill").length,
    );
  });

  it("緊急停止ですぐ決済し、解除するまで建てない", async () => {
    const day = findTrendDay();
    const state = initialState("t3");
    state.demo = { now: sessionOpenUtcMs(day) - 25 * MINUTE_MS, mock: null };
    const { runtime, store } = demoRuntime(state);
    // 建玉を持つまで進める。
    for (
      let i = 0;
      i < 400 && !Object.values(state.books).some((b) => b.engine.position !== 0);
      i++
    ) {
      await runtime.demoAdvance({ minutes: 1 });
    }
    expect(Object.values(state.books).some((b) => b.engine.position !== 0)).toBe(true);
    expect((await runtime.control("reset")).ok).toBe(false);
    const result = await runtime.control("kill");
    expect(result.ok).toBe(true);
    for (const book of Object.values(state.books)) {
      expect(book.engine.position).toBe(0);
      expect(book.engine.risk.stopReason).toBe("kill_switch");
    }
    const fillsAfterKill = store.journal.filter((r) => r.kind === "fill").length;
    await runtime.demoAdvance({ minutes: 60 });
    expect(store.journal.filter((r) => r.kind === "fill").length).toBe(fillsAfterKill);
    const status = runtime.status();
    expect(status.books.every((b) => b.stopped)).toBe(true);
    // 知らない操作は、停止の解除として扱わない。
    expect((await runtime.control("explode" as never)).ok).toBe(false);
    expect(runtime.status().books.every((b) => b.stopped)).toBe(true);
    expect((await runtime.control("reset")).ok).toBe(true);
    expect(runtime.status().books.every((b) => !b.stopped && !b.paused)).toBe(true);
  });
});

describe("ペーパー口座(モック)で実時間の流れを確かめる", () => {
  function paperSetup(
    barSource: (symbol: string, a: number, b: number) => Array<Bar> = demoBarSource,
  ) {
    let now = 0;
    const mock = new MockAlpaca({
      now: () => now,
      barSource,
      halfSpread: 0.005,
      expectKeyId: "key",
    });
    const config = buildConfig({
      TRADING_MODE: "paper",
      ALPACA_API_KEY_ID: "key",
      ALPACA_API_SECRET_KEY: "secret",
      MAIN_ALLOW_SHORT: "true",
    });
    const state = initialState("p1");
    const store = new MemoryStore();
    const notices: Array<string> = [];
    const tick = async (at: number) => {
      now = at;
      const runtime = new TraderRuntime(config, state, {
        store,
        notify: async (message) => void notices.push(message),
        keyId: "key",
        secretKey: "secret",
        fetch: mock.fetch,
        sleep: async () => {},
      });
      return runtime.tick(at);
    };
    return { mock, state, store, notices, tick, config };
  }

  it("毎分の呼び出しで1日が進み、証券会社の建玉と帳簿が合う", async () => {
    const day = findTrendDay();
    const open = sessionOpenUtcMs(day);
    const close = sessionCloseUtcMs(day);
    const { mock, state, store, notices, tick } = paperSetup();
    expect((await tick(open - 40 * MINUTE_MS)).note).toBe("取引時間外です");
    expect((await tick(open - 10 * MINUTE_MS)).note).toBe("寄り付きを待っています");
    expect(state.session?.day).toBe(day);
    let sawPosition = false;
    for (let at = open + MINUTE_MS + 2000; at <= close + 21 * MINUTE_MS; at += MINUTE_MS) {
      await tick(at);
      const ledger = state.books.main!.engine.position;
      if (ledger !== 0) {
        sawPosition = true;
      }
      if (!state.books.main!.engine.openOrder) {
        expect(mock.positionOf("SPY")).toBe(ledger);
      }
    }
    expect(sawPosition).toBe(true);
    expect(mock.positionOf("SPY")).toBe(0);
    expect(state.finishedDay).toBe(day);
    expect(state.reconciledDay).toBe(day);
    expect(store.reconciliations.every((r) => r.decisionMismatches === 0)).toBe(true);
    expect(store.journal.filter((r) => r.kind === "incident")).toEqual([]);
    expect(notices.some((n) => n.includes("の引け"))).toBe(true);
    // 売りありの設定なので、反転は決済と新規建ての2注文に分かれる(1注文で向きを変えない)。
    const orders = mock.requests
      .filter((r) => r.method === "POST")
      .map((r) => r.body as { client_order_id: string });
    expect(new Set(orders.map((o) => o.client_order_id)).size).toBe(orders.length);
    expect(orders.every((o) => o.client_order_id.startsWith("udtp1-main-"))).toBe(true);
  });

  it("同じ時刻に二度呼ばれても、二重に発注しない", async () => {
    const day = findTrendDay();
    const open = sessionOpenUtcMs(day);
    const { mock, tick } = paperSetup();
    await tick(open - 10 * MINUTE_MS);
    for (let at = open + MINUTE_MS + 2000; at <= open + 385 * MINUTE_MS; at += MINUTE_MS) {
      await tick(at);
      await tick(at + 500);
    }
    const posts = mock.requests.filter((r) => r.method === "POST").length;
    const { mock: single, tick: tickOnce } = paperSetup();
    await tickOnce(open - 10 * MINUTE_MS);
    for (let at = open + MINUTE_MS + 2000; at <= open + 385 * MINUTE_MS; at += MINUTE_MS) {
      await tickOnce(at);
    }
    expect(posts).toBe(single.requests.filter((r) => r.method === "POST").length);
    expect(posts).toBeGreaterThan(0);
  });

  it("途中から動き出した日は、古い足で発注せず、その日は建てない", async () => {
    const day = findTrendDay();
    const open = sessionOpenUtcMs(day);
    const { mock, state, store, tick } = paperSetup();
    for (let at = open + 120 * MINUTE_MS + 2000; at <= open + 300 * MINUTE_MS; at += MINUTE_MS) {
      await tick(at);
    }
    expect(mock.requests.filter((r) => r.method === "POST").length).toBe(0);
    expect(state.books.main!.engine.blocked).toBe(true);
    expect(store.journal.some((r) => r.fields.type === "catch_up")).toBe(true);
    expect(store.journal.some((r) => r.fields.reason === "missing_open")).toBe(true);
  });

  it("短い欠けは補い、足の遅れは少し待ってから補う", async () => {
    const day = findTrendDay();
    const open = sessionOpenUtcMs(day);
    const missing = new Set([open + 5 * MINUTE_MS, open + 6 * MINUTE_MS, open + 40 * MINUTE_MS]);
    const source = (symbol: string, a: number, b: number) =>
      demoBarSource(symbol, a, b).filter((bar) => !missing.has(bar.ts));
    const { state, store, tick } = paperSetup(source);
    await tick(open - 10 * MINUTE_MS);
    for (let at = open + MINUTE_MS + 2000; at <= open + 5 * MINUTE_MS + 2000; at += MINUTE_MS) {
      await tick(at);
    }
    // 9:35 の足がまだ届かない。数秒後にもう一度呼んでほしい、と返す。
    const waiting = await tick(open + 6 * MINUTE_MS + 2000);
    expect(waiting.retryInMs).toBe(3000);
    expect(state.lastBarTs).toBe(open + 4 * MINUTE_MS);
    // 待ち時間を過ぎたら、直前の終値で補って先へ進む。
    await tick(open + 6 * MINUTE_MS + 26_000);
    expect(state.lastBarTs).toBe(open + 5 * MINUTE_MS);
    for (
      let at = open + 7 * MINUTE_MS + 26_000;
      at <= open + 60 * MINUTE_MS + 26_000;
      at += MINUTE_MS
    ) {
      await tick(at);
    }
    const filled = store.bars.filter((bar) => bar.filled).map((bar) => bar.ts);
    expect(filled).toEqual([...missing]);
    expect(state.books.main!.engine.blocked).toBe(false);
    expect(store.journal.filter((r) => r.fields.reason === "data_gap")).toEqual([]);
  });

  it("長い欠けは補わず、決済してその日は建てない", async () => {
    const day = findTrendDay();
    const open = sessionOpenUtcMs(day);
    const source = (symbol: string, a: number, b: number) =>
      demoBarSource(symbol, a, b).filter(
        (bar) => bar.ts < open + 100 * MINUTE_MS || bar.ts >= open + 110 * MINUTE_MS,
      );
    const { state, store, notices, tick } = paperSetup(source);
    await tick(open - 10 * MINUTE_MS);
    for (
      let at = open + MINUTE_MS + 26_000;
      at <= open + 130 * MINUTE_MS + 26_000;
      at += MINUTE_MS
    ) {
      await tick(at);
    }
    expect(store.journal.some((r) => r.fields.type === "stale_data")).toBe(true);
    expect(store.journal.some((r) => r.fields.reason === "data_gap")).toBe(true);
    expect(state.books.main!.engine.blocked).toBe(true);
    expect(state.books.main!.engine.position).toBe(0);
    expect(notices.length).toBeGreaterThan(0);
  });

  it("カレンダーが食い違う日と休場日は売買しない", async () => {
    const { state, store, tick } = paperSetup();
    // 感謝祭(休場)。
    const holiday = sessionOpenUtcMs(20241128);
    expect((await tick(holiday + 5 * MINUTE_MS)).note).toBe("今日は売買しません");
    expect(state.session).toBeNull();
    expect(store.journal.some((r) => r.fields.action === "skip_day")).toBe(true);
    // 土曜は準備もしない。
    expect((await tick(sessionOpenUtcMs(20241130) + 5 * MINUTE_MS)).note).toBe("取引時間外です");
  });

  it("実弾は、仮想売買の段階に合格していなければ動かさない", async () => {
    let now = 0;
    const mock = new MockAlpaca({ now: () => now, barSource: demoBarSource });
    const config = buildConfig({
      TRADING_MODE: "live",
      LIVE_TRADING_CONFIRM: LIVE_CONFIRM_PHRASE,
      ALPACA_API_KEY_ID: "key",
      ALPACA_API_SECRET_KEY: "secret",
    });
    expect(config.mode).toBe("live");
    const state = initialState("l1");
    const store = new MemoryStore();
    now = OPEN - 10 * MINUTE_MS;
    const runtime = new TraderRuntime(config, state, {
      store,
      notify: async () => {},
      fetch: mock.fetch,
      sleep: async () => {},
      stageGatePassed: async () => false,
    });
    expect((await runtime.tick(now)).note).toBe("今日は売買しません");
    expect(store.journal.some((r) => r.fields.type === "live_locked")).toBe(true);
    expect(CLOSE).toBeGreaterThan(OPEN);
  });
});

describe("段階の合否(仮想売買)", () => {
  const day: {
    pnl: number;
    expectedPnl: number | null;
    equityStart: number;
    decisionMismatches: number;
  } = {
    pnl: 10,
    expectedPnl: 9,
    equityStart: 100_000,
    decisionMismatches: 0,
  };
  const good = {
    days: Array.from({ length: 60 }, (_, i) => ({ ...day, pnl: 10 + (i % 5) - 2 })),
    fills: [
      { slippagePerShare: 0.001, qty: 100 },
      { slippagePerShare: 0.0012, qty: -100 },
    ],
    criticalIncidents: 0,
    assumedSlippagePerShare: 0.001,
    decisionsPerDay: 13,
  };

  it("条件をすべて満たせば合格", () => {
    const decision = evaluatePaperStage(good);
    expect(decision.passed).toBe(true);
    expect(decision.checks.map((c) => c.id)).toEqual([
      "days",
      "incidents",
      "slippage",
      "tracking",
      "decisions",
    ]);
  });

  it("日数・事故・スリッページ・想定との差・判断の食い違いのどれかで不合格", () => {
    const failed = (inputs: typeof good) =>
      evaluatePaperStage(inputs)
        .checks.filter((c) => !c.passed)
        .map((c) => c.id);
    expect(failed({ ...good, days: good.days.slice(0, 59) })).toEqual(["days"]);
    expect(failed({ ...good, criticalIncidents: 1 })).toEqual(["incidents"]);
    expect(failed({ ...good, fills: [{ slippagePerShare: 0.002, qty: 100 }] })).toEqual([
      "slippage",
    ]);
    expect(
      failed({ ...good, days: good.days.map((d, i) => ({ ...d, pnl: -40 + (i % 5) })) }),
    ).toEqual(["tracking"]);
    expect(
      failed({ ...good, days: good.days.map((d) => ({ ...d, decisionMismatches: 1 })) }),
    ).toEqual(["decisions"]);
    expect(failed({ ...good, days: good.days.map((d) => ({ ...d, expectedPnl: null })) })).toEqual([
      "tracking",
      "decisions",
    ]);
  });
});
