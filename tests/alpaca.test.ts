import { describe, expect, it } from "vite-plus/test";
import { AlpacaClient, AlpacaError } from "../src/core/alpaca/client";
import {
  barsFromAlpaca,
  fetchBarsRange,
  fillMissingMinutes,
  monthRanges,
} from "../src/core/alpaca/data";
import { MockAlpaca } from "../src/core/alpaca/mock";
import { validateBars } from "../src/core/bars";
import { orderStateFromAlpaca } from "../src/core/broker/alpaca";
import { MINUTE_MS } from "../src/core/time";

const bar = (t: string, c = 100) => ({ t, o: c - 1, h: c + 1, l: c - 2, c, v: 50, n: 5, vw: c });
const page = (
  bars: unknown,
  token: string | null = null,
  status = 200,
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify({ bars, symbol: "SPY", next_page_token: token }), {
    status,
    headers,
  });

function fakeFetch(responses: Array<Response | Error>) {
  const requests: Array<{ url: URL; headers: Headers }> = [];
  const queue = [...responses];
  const fetch = async (input: string, init?: RequestInit) => {
    requests.push({ url: new URL(input), headers: new Headers(init?.headers) });
    const next = queue.shift();
    if (!next) {
      throw new Error("応答が足りません");
    }
    if (next instanceof Error) {
      throw next;
    }
    return next;
  };
  return { fetch, requests };
}

const client = (
  fetch: (input: string, init?: RequestInit) => Promise<Response>,
  sleeps: Array<number> = [],
) =>
  new AlpacaClient({
    keyId: "key",
    secretKey: "secret",
    fetch,
    sleep: async (ms) => void sleeps.push(ms),
    maxAttempts: 3,
  });

describe("Alpaca からの足の取得", () => {
  it("日付の範囲を暦月ごとに分ける", () => {
    expect(monthRanges(20240115, 20240310)).toEqual([
      [20240115, 20240131],
      [20240201, 20240229],
      [20240301, 20240310],
    ]);
    expect(monthRanges(20241231, 20250101)).toEqual([
      [20241231, 20241231],
      [20250101, 20250101],
    ]);
    expect(monthRanges(20240102, 20240102)).toEqual([[20240102, 20240102]]);
    expect(() => monthRanges(20240103, 20240102)).toThrow();
  });

  it("ページをすべてたどり、鍵をヘッダーで送る(bars が null のページも続ける)", async () => {
    const { fetch, requests } = fakeFetch([
      page([bar("2024-01-02T14:30:00Z", 100)], "first+/="),
      page(null, "second"),
      page([bar("2024-01-02T14:31:00Z", 101)]),
    ]);
    const bars = await client(fetch).getBars({ symbol: "SPY", start: "a", end: "b", feed: "sip" });
    expect(bars.map((b) => b.c)).toEqual([100, 101]);
    expect(requests[1]!.url.searchParams.get("page_token")).toBe("first+/=");
    expect(requests[2]!.url.searchParams.get("page_token")).toBe("second");
    expect(requests[0]!.headers.get("APCA-API-KEY-ID")).toBe("key");
    expect(requests[0]!.url.searchParams.get("adjustment")).toBe("all");
    expect(requests[0]!.url.searchParams.get("timeframe")).toBe("1Min");
    expect(requests[0]!.url.searchParams.get("limit")).toBe("10000");
  });

  it("総本数の上限に達したら先頭の足だけを返し、次のページを要求しない", async () => {
    const { fetch, requests } = fakeFetch([
      page([bar("2024-01-02T14:30:00Z", 100), bar("2024-01-02T14:31:00Z", 101)], "second"),
      page([bar("2024-01-02T14:32:00Z", 102), bar("2024-01-02T14:33:00Z", 103)], "third"),
      page([bar("2024-01-02T14:34:00Z", 104)]),
    ]);
    const bars = await client(fetch).getBars({
      symbol: "SPY",
      start: "a",
      end: "b",
      feed: "sip",
      limit: 2,
      maxBars: 3,
    });
    expect(bars.map((b) => b.c)).toEqual([100, 101, 102]);
    expect(requests).toHaveLength(2);
    expect(requests.map(({ url }) => url.searchParams.get("limit"))).toEqual(["2", "2"]);
    expect(requests[1]!.url.searchParams.get("page_token")).toBe("second");
  });

  it.each([
    [5, "5"],
    [12_000, "10000"],
  ])("maxBars が %s のとき、省略した limit を %s にする", async (maxBars, limit) => {
    const { fetch, requests } = fakeFetch([page([bar("2024-01-02T14:30:00Z")])]);
    const bars = await client(fetch).getBars({
      symbol: "SPY",
      start: "a",
      end: "b",
      feed: "sip",
      maxBars,
    });
    expect(bars).toHaveLength(1);
    expect(requests[0]!.url.searchParams.get("limit")).toBe(limit);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "不正な maxBars (%s) を通信前に拒む",
    async (maxBars) => {
      const { fetch, requests } = fakeFetch([]);
      await expect(
        client(fetch).getBars({ symbol: "SPY", start: "a", end: "b", feed: "sip", maxBars }),
      ).rejects.toThrow(RangeError);
      expect(requests).toHaveLength(0);
    },
  );

  it("モックで上限付きは1回で5本、上限なしは5本ずつ全ページを取得する", async () => {
    const start = Date.UTC(2024, 0, 2, 14, 30);
    const source = Array.from({ length: 50 }, (_, index) => ({
      ts: start + index * MINUTE_MS,
      open: 100,
      high: 101,
      low: 99,
      close: 100,
      volume: 50,
    }));
    const end = start + source.length * MINUTE_MS;
    const mock = new MockAlpaca({ now: () => end, barSource: () => source });
    const alpaca = client(mock.fetch);
    const options = {
      symbol: "SPY",
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      feed: "sip" as const,
    };

    const limited = await alpaca.getBars({ ...options, maxBars: 5 });
    expect(limited).toHaveLength(5);
    expect(mock.requests).toHaveLength(1);

    const all = await alpaca.getBars({ ...options, limit: 5 });
    expect(all.map(({ t }) => Date.parse(t))).toEqual(source.map(({ ts }) => ts));
    expect(limited).toEqual(all.slice(0, 5));
    expect(mock.requests).toHaveLength(11);
  });

  it("一時的な失敗はやり直し、鍵の誤りはやり直さない", async () => {
    const sleeps: Array<number> = [];
    const flaky = fakeFetch([
      new TypeError("fetch failed"),
      new Response("busy", { status: 429, headers: { "retry-after": "2" } }),
      page([bar("2024-01-02T14:30:00Z")]),
    ]);
    const bars = await client(flaky.fetch, sleeps).getBars({
      symbol: "SPY",
      start: "a",
      end: "b",
      feed: "sip",
    });
    expect(bars.length).toBe(1);
    expect(sleeps).toEqual([500, 2000]);

    const denied = fakeFetch([new Response("{}", { status: 403 })]);
    await expect(
      client(denied.fetch).getBars({ symbol: "SPY", start: "a", end: "b", feed: "sip" }),
    ).rejects.toThrow(/鍵が無効/);
    expect(denied.requests.length).toBe(1);

    const down = fakeFetch([
      new Response("x", { status: 500 }),
      new Response("x", { status: 502 }),
      new Response("x", { status: 503 }),
    ]);
    const error = await client(down.fetch)
      .getBars({ symbol: "SPY", start: "a", end: "b", feed: "sip" })
      .catch((error_: unknown) => error_);
    expect(error).toBeInstanceOf(AlpacaError);
    expect((error as AlpacaError).status).toBe(503);
  });

  it("読めない足と、同じページトークンのくり返しを拒む", async () => {
    const bad = fakeFetch([page([{ t: "2024-01-02T14:30:00Z", o: 1 }])]);
    await expect(
      client(bad.fetch).getBars({ symbol: "SPY", start: "a", end: "b", feed: "sip" }),
    ).rejects.toThrow(/読み取れません/);
    const loop = fakeFetch([page([], "same"), page([], "same")]);
    await expect(
      client(loop.fetch).getBars({ symbol: "SPY", start: "a", end: "b", feed: "sip" }),
    ).rejects.toThrow(/重複/);
  });

  it("取引時間内の足だけを残し、月ごとに問い合わせる", async () => {
    const { fetch, requests } = fakeFetch([
      page([bar("2024-01-31T14:29:00Z"), bar("2024-01-31T14:30:00Z"), bar("2024-01-31T21:00:00Z")]),
      page([bar("2024-02-01T14:30:00Z")]),
    ]);
    const months: Array<number> = [];
    const bars = await fetchBarsRange(client(fetch), "SPY", 20240131, 20240201, {
      onMonth: (_first, _last, count) => months.push(count),
    });
    expect(bars.length).toBe(2);
    expect(months).toEqual([1, 1]);
    // ニューヨークの 0:00 と 23:59:59 を UTC に直して送る。
    expect(requests[0]!.url.searchParams.get("start")).toBe("2024-01-31T05:00:00.000Z");
    expect(requests[0]!.url.searchParams.get("end")).toBe("2024-02-01T04:59:59.000Z");
  });

  it("各日の観測範囲内の欠けを、直前の終値と出来高0で補う", () => {
    const raw = barsFromAlpaca([
      bar("2024-01-02T14:30:00Z", 100),
      bar("2024-01-02T14:33:00Z", 103),
      bar("2024-01-03T14:31:00Z", 110),
      bar("2024-01-03T14:32:00Z", 111),
    ]);
    const { bars, filled } = fillMissingMinutes(raw);
    expect(filled).toBe(2);
    expect(bars.length).toBe(6);
    expect(Array.from(bars.close.subarray(0, 4))).toEqual([100, 100, 100, 103]);
    expect(Array.from(bars.volume.subarray(0, 4))).toEqual([50, 0, 0, 50]);
    expect(bars.open[1]).toBe(100);
    expect(validateBars(bars).missingMinutes).toBe(0);
    // 日をまたいだ間(翌日の寄り付き前)は補わない。
    expect(fillMissingMinutes(bars).filled).toBe(0);
    // 上限より長い欠けは補わない。
    expect(fillMissingMinutes(raw, 1).filled).toBe(0);
  });
});

describe("Alpaca の注文の読み替え", () => {
  const order = {
    id: "o1",
    client_order_id: "c1",
    symbol: "SPY",
    qty: "10",
    filled_qty: "0",
    filled_avg_price: null,
    side: "sell" as const,
    type: "market",
    time_in_force: "day",
    status: "new",
    filled_at: null,
  };

  it("売りは負の株数にし、状態を読み替える", () => {
    expect(orderStateFromAlpaca(order)).toMatchObject({
      status: "accepted",
      qty: -10,
      filledQty: 0,
      avgFillPrice: null,
    });
    expect(
      orderStateFromAlpaca({
        ...order,
        status: "partially_filled",
        filled_qty: "4",
        filled_avg_price: "500.25",
      }),
    ).toMatchObject({ status: "partially_filled", filledQty: -4, avgFillPrice: 500.25 });
    const filled = orderStateFromAlpaca({
      ...order,
      status: "filled",
      filled_qty: "10",
      filled_avg_price: "500.5",
      filled_at: "2024-01-02T14:31:00.123456789Z",
    });
    expect(filled.status).toBe("filled");
    expect(filled.filledTs).toBe(Date.UTC(2024, 0, 2, 14, 31, 0, 123));
    expect(orderStateFromAlpaca({ ...order, status: "replaced" }).status).toBe("canceled");
    expect(orderStateFromAlpaca({ ...order, status: "rejected" }).rejectReason).not.toBeNull();
    // 知らない状態は、約定の有無で受付中か一部約定かを決める。
    expect(orderStateFromAlpaca({ ...order, status: "pending_new" }).status).toBe("accepted");
  });

  it("発注は自動でやり直さず、失敗の確からしさを区別する", async () => {
    const network = fakeFetch([new TypeError("reset")]);
    const uncertain = await client(network.fetch)
      .submitMarketOrder({ symbol: "SPY", qty: 1, side: "buy", clientOrderId: "c" })
      .catch((error: unknown) => error);
    expect((uncertain as AlpacaError).uncertain).toBe(true);
    expect(network.requests.length).toBe(1);

    const rejected = fakeFetch([
      new Response(JSON.stringify({ code: 40310000, message: "insufficient buying power" }), {
        status: 403,
      }),
    ]);
    const certain = await client(rejected.fetch)
      .submitMarketOrder({ symbol: "SPY", qty: 1, side: "buy", clientOrderId: "c" })
      .catch((error: unknown) => error);
    expect((certain as AlpacaError).uncertain).toBe(false);
    expect((certain as AlpacaError).message).toContain("insufficient buying power");

    const server = fakeFetch([new Response("oops", { status: 502 })]);
    const unknown = await client(server.fetch)
      .submitMarketOrder({ symbol: "SPY", qty: 1, side: "buy", clientOrderId: "c" })
      .catch((error: unknown) => error);
    expect((unknown as AlpacaError).uncertain).toBe(true);
  });
});
