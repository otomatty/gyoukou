import { describe, expect, it } from "vite-plus/test";
import { readBarsFile } from "../cli/io";
import { formatBarsCsv, parseBarsCsv, toSessionSeries, validateBars } from "../src/core/bars";
import {
  earlyCloseDates,
  holidays,
  isEarlyClose,
  isTradingDay,
  tradingDaysBetween,
} from "../src/core/calendar";
import { PAPER_COST } from "../src/core/cost";
import { DEFAULT_GATE_THRESHOLDS, evaluateGate } from "../src/core/gate";
import { computeMetrics, maxDrawdownOf, sharpeOf } from "../src/core/metrics";
import { computeTargets } from "../src/core/signals";
import { DEFAULT_PARAMS, IntradayMomentum } from "../src/core/strategy/intraday-momentum";
import { makeBars } from "../src/core/synthetic";
import {
  dayKeyToIso,
  isoToDayKey,
  lastMinute,
  nyOffsetMinutes,
  sessionCloseUtcMs,
  sessionOpenUtcMs,
  sessionPosition,
} from "../src/core/time";
import { backtestRange } from "../src/core/validation";

describe("ニューヨーク時間", () => {
  it("夏時間の規則が Intl の結果と一致する(2016〜2030年)", () => {
    const format = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      timeZoneName: "shortOffset",
    });
    for (let ms = Date.UTC(2016, 0, 1, 12); ms < Date.UTC(2031, 0, 1); ms += 6 * 3_600_000) {
      const name = format.formatToParts(ms).find((p) => p.type === "timeZoneName")!.value;
      expect(nyOffsetMinutes(ms), new Date(ms).toISOString()).toBe(name === "GMT-4" ? -240 : -300);
    }
  });

  it("切り替えの時刻ちょうどで差が変わる", () => {
    expect(nyOffsetMinutes(Date.UTC(2024, 2, 10, 6, 59))).toBe(-300);
    expect(nyOffsetMinutes(Date.UTC(2024, 2, 10, 7, 0))).toBe(-240);
    expect(nyOffsetMinutes(Date.UTC(2024, 10, 3, 5, 59))).toBe(-240);
    expect(nyOffsetMinutes(Date.UTC(2024, 10, 3, 6, 0))).toBe(-300);
  });

  it("取引時間内の足に日付と分を付ける", () => {
    expect(sessionPosition(Date.UTC(2024, 0, 2, 14, 30))).toEqual({ day: 20240102, minute: 0 });
    expect(sessionPosition(Date.UTC(2024, 0, 2, 20, 59))).toEqual({ day: 20240102, minute: 389 });
    expect(sessionPosition(Date.UTC(2024, 0, 2, 14, 29))).toBeNull();
    expect(sessionPosition(Date.UTC(2024, 0, 2, 21, 0))).toBeNull();
    // 夏時間は UTC 13:30 が寄り付き。
    expect(sessionPosition(Date.UTC(2024, 6, 1, 13, 30))).toEqual({ day: 20240701, minute: 0 });
    // 短縮取引の日は 13:00 まで。
    expect(sessionPosition(Date.UTC(2024, 6, 3, 16, 59))).toEqual({ day: 20240703, minute: 209 });
    expect(sessionPosition(Date.UTC(2024, 6, 3, 17, 0))).toBeNull();
    expect(lastMinute(20240703)).toBe(209);
  });

  it("寄り付きと引けの時刻を返す", () => {
    expect(sessionOpenUtcMs(20240102)).toBe(Date.UTC(2024, 0, 2, 14, 30));
    expect(sessionOpenUtcMs(20240701)).toBe(Date.UTC(2024, 6, 1, 13, 30));
    expect(sessionCloseUtcMs(20240102)).toBe(Date.UTC(2024, 0, 2, 21, 0));
    expect(sessionCloseUtcMs(20241129)).toBe(Date.UTC(2024, 10, 29, 18, 0));
  });

  it("日付の文字列を検査する", () => {
    expect(dayKeyToIso(isoToDayKey("2024-02-29"))).toBe("2024-02-29");
    expect(() => isoToDayKey("2023-02-29")).toThrow();
    expect(() => isoToDayKey("2024/01/02")).toThrow();
  });
});

describe("取引カレンダー", () => {
  it("短縮取引の日が 2016〜2026年の実績と一致する", () => {
    const expected = [
      "2016-11-25",
      "2017-07-03",
      "2017-11-24",
      "2018-07-03",
      "2018-11-23",
      "2018-12-24",
      "2019-07-03",
      "2019-11-29",
      "2019-12-24",
      "2020-11-27",
      "2020-12-24",
      "2021-11-26",
      "2022-11-25",
      "2023-07-03",
      "2023-11-24",
      "2024-07-03",
      "2024-11-29",
      "2024-12-24",
      "2025-07-03",
      "2025-11-28",
      "2025-12-24",
      "2026-11-27",
      "2026-12-24",
    ];
    const actual: Array<string> = [];
    for (let year = 2016; year <= 2026; year++) {
      for (const day of earlyCloseDates(year)) {
        actual.push(dayKeyToIso(day));
      }
    }
    expect(actual.sort()).toEqual(expected);
    expect(isEarlyClose(20260703)).toBe(false);
    expect(isEarlyClose(20211224)).toBe(false);
  });

  it("休場日を規則から計算する", () => {
    const of = (year: number) => [...holidays(year)].map(dayKeyToIso).sort();
    expect(of(2024)).toEqual([
      "2024-01-01",
      "2024-01-15",
      "2024-02-19",
      "2024-03-29",
      "2024-05-27",
      "2024-06-19",
      "2024-07-04",
      "2024-09-02",
      "2024-11-28",
      "2024-12-25",
    ]);
    // 元日が土曜の年は、前年の大みそかも当年も休場にならない。独立記念日とクリスマスは振り替える。
    expect(of(2022)).toEqual([
      "2022-01-17",
      "2022-02-21",
      "2022-04-15",
      "2022-05-30",
      "2022-06-20",
      "2022-07-04",
      "2022-09-05",
      "2022-11-24",
      "2022-12-26",
    ]);
    expect(of(2021)).toContain("2021-12-24");
    expect(of(2021)).not.toContain("2021-06-18");
    expect(of(2018)).toContain("2018-12-05");
    expect(of(2025)).toContain("2025-01-09");
    expect(isTradingDay(20240706)).toBe(false);
    expect(tradingDaysBetween(20240101, 20241231).length).toBe(252);
    expect(tradingDaysBetween(20230101, 20231231).length).toBe(250);
  });
});

describe("足の読み書きと検査", () => {
  it("CSV を読み、時刻順に並べる", () => {
    const text = [
      "ts,open,high,low,close,volume,extra",
      "2024-01-02 14:31:00+00:00,2,3,1,2,10,x",
      "2024-01-02T14:30:00Z,1,2,1,2,5,y",
      "2024-01-02T09:32:00-05:00,3,3,3,3,,z",
    ].join("\r\n");
    const bars = parseBarsCsv(text);
    expect(Array.from(bars.ts)).toEqual([
      Date.UTC(2024, 0, 2, 14, 30),
      Date.UTC(2024, 0, 2, 14, 31),
      Date.UTC(2024, 0, 2, 14, 32),
    ]);
    expect(Number.isNaN(bars.volume[2]!)).toBe(true);
    expect(parseBarsCsv(formatBarsCsv(bars)).close[1]).toBe(2);
    expect(() => parseBarsCsv("ts,open\n1,2\n")).toThrow(/high/);
  });

  it("異常な足と欠けを数える", () => {
    const text = [
      "ts,open,high,low,close,volume",
      "2024-01-02T14:30:00Z,1,2,1,2,5",
      "2024-01-02T14:30:00Z,1,2,1,2,5",
      "2024-01-02T14:33:00Z,5,4,3,2,5",
      "2024-01-02T14:34:00Z,0,1,1,1,5",
      "2024-01-02T14:35:00Z,2,1,3,2,5",
      "2024-01-03T14:30:00Z,1,2,1,2,5",
      "2024-01-03T03:00:00Z,1,2,1,2,5",
    ].join("\n");
    const report = validateBars(parseBarsCsv(text));
    expect(report).toEqual({
      duplicateTs: 1,
      nonpositivePrices: 1,
      highBelowLow: 1,
      openCloseOutsideRange: 3,
      missingMinutes: 2,
      continuousDays: 1,
      sessionDays: 2,
    });
  });
});

describe("架空データ", () => {
  it("同じ種なら同じ足になり、種が違えば違う足になる", () => {
    const a = makeBars({ days: 3, seed: 5 });
    const b = makeBars({ days: 3, seed: 5 });
    const c = makeBars({ days: 3, seed: 6 });
    expect(Array.from(a.close)).toEqual(Array.from(b.close));
    expect(a.close[100]).not.toBe(c.close[100]);
    expect(validateBars(a)).toMatchObject({
      duplicateTs: 0,
      highBelowLow: 0,
      openCloseOutsideRange: 0,
      missingMinutes: 0,
      continuousDays: 3,
    });
  });

  it("休場日を飛ばし、短縮取引の日は 210 本にする", () => {
    const bars = makeBars({ days: 4, seed: 1, startDate: "2024-11-27" });
    const session = toSessionSeries(bars);
    expect(session.days.map((d) => [dayKeyToIso(d.day), d.end - d.start])).toEqual([
      ["2024-11-27", 390],
      ["2024-11-29", 210],
      ["2024-12-02", 390],
      ["2024-12-03", 390],
    ]);
  });
});

describe("戦略は先の足を見ない", () => {
  const bars = readBarsFile("tests/fixtures/trend60.bars.csv.gz");
  const session = toSessionSeries(bars);

  it("先の足を書き換えても、それより前の判断が変わらない", () => {
    const base = computeTargets(session, new IntradayMomentum(DEFAULT_PARAMS));
    const cut = session.days[40]!.start + 123;
    const changed = { ...session, close: session.close.slice(), open: session.open.slice() };
    for (let i = cut; i < session.length; i++) {
      changed.close[i] = changed.close[i]! * 1.2;
      changed.open[i] = changed.open[i]! * 0.8;
    }
    const after = computeTargets(changed, new IntradayMomentum(DEFAULT_PARAMS));
    expect(Array.from(after.target.subarray(0, cut))).toEqual(
      Array.from(base.target.subarray(0, cut)),
    );
    expect(Array.from(after.target.subarray(cut))).not.toEqual(
      Array.from(base.target.subarray(cut)),
    );
  });

  it("途中で状態を保存して戻しても、同じ判断になる", () => {
    const whole = new IntradayMomentum(DEFAULT_PARAMS);
    const expected = computeTargets(session, whole, { diagnostics: true });
    const cut = session.days[30]!.start + 200;
    const first = new IntradayMomentum(DEFAULT_PARAMS);
    const bar = (i: number) => ({
      ts: session.ts[i]!,
      open: session.open[i]!,
      high: session.high[i]!,
      low: session.low[i]!,
      close: session.close[i]!,
      volume: session.volume[i]!,
    });
    for (let i = 0; i < cut; i++) {
      first.onBar(bar(i));
    }
    // oxlint-disable-next-line unicorn/prefer-structured-clone -- JSON で保存される状況を再現する。
    const snapshot = JSON.parse(JSON.stringify(first.snapshot()));
    const second = new IntradayMomentum(DEFAULT_PARAMS);
    second.restore(snapshot);
    for (let i = cut; i < session.length; i++) {
      const target = second.onBar(bar(i));
      const isLastOfDay = session.days.some((d) => d.end - 1 === i);
      if (!isLastOfDay) {
        expect(target).toBe(expected.target[i]);
      }
      if (i === cut) {
        expect(second.diagnostics().vwap).toBe(expected.vwap[i]);
      }
    }
  });

  it("引数を検査する", () => {
    expect(() => new IntradayMomentum({ ...DEFAULT_PARAMS, lookbackDays: 0 })).toThrow();
    expect(() => new IntradayMomentum({ ...DEFAULT_PARAMS, minLookbackDays: 15 })).toThrow();
    expect(() => new IntradayMomentum({ ...DEFAULT_PARAMS, decisionEveryMin: 0 })).toThrow();
  });
});

describe("成績の指標と合否", () => {
  it("手計算と一致する", () => {
    const returns = [0.01, -0.005, 0.02, 0];
    const mean = 0.00625;
    const std = Math.sqrt(returns.reduce((s, r) => s + (r - mean) ** 2, 0) / 3);
    expect(sharpeOf(returns)).toBeCloseTo((mean / std) * Math.sqrt(252), 12);
    expect(sharpeOf([0.01, 0.01])).toBe(0);
    expect(maxDrawdownOf([0.1, -0.5, 0.1])).toBeCloseTo(0.5, 12);
    const metrics = computeMetrics({
      initialEquity: 100,
      trades: [],
      daily: returns.map((ret, i) => ({
        day: 20240102 + i,
        tradable: true,
        equityStart: 100,
        grossPnl: ret * 100,
        cost: 0,
        pnl: ret * 100,
        ret,
        equityEnd: 100 + ret * 100,
        nOrders: 0,
        shares: 1,
      })),
    });
    expect(metrics.nDays).toBe(4);
    expect(metrics.totalReturn).toBeCloseTo(1.01 * 0.995 * 1.02 - 1, 12);
    expect(metrics.tStat).toBeCloseTo(metrics.sharpe * Math.sqrt(4 / 252), 12);
  });

  it("gate-v2 は1つでも届かなければ不合格にする", () => {
    const good = {
      nDays: 1500,
      totalReturn: 0.5,
      cagr: 0.08,
      annVol: 0.07,
      sharpe: 1.2,
      tStat: 2.9,
      maxDrawdown: 0.1,
      nTrades: 1300,
      winRate: 0.4,
      avgTradePnl: 10,
      grossPnl: 1,
      totalCost: 1,
      netPnl: 1,
    };
    expect(evaluateGate(good, good).passed).toBe(true);
    expect(evaluateGate({ ...good, tStat: 1.99 }, good).failed).toEqual(["tStat"]);
    expect(evaluateGate({ ...good, sharpe: 0.79, nTrades: 199 }, good).failed).toEqual([
      "sharpe",
      "nTrades",
    ]);
    expect(evaluateGate(good, { ...good, totalReturn: 0 }).failed).toEqual([
      "costScaledTotalReturn",
    ]);
    expect(evaluateGate({ ...good, maxDrawdown: 0.21 }, good, DEFAULT_GATE_THRESHOLDS).passed).toBe(
      false,
    );
  });

  it("毎日、引けで建玉が0になる", () => {
    const bars = readBarsFile("tests/fixtures/trend60.bars.csv.gz");
    const session = toSessionSeries(bars);
    const targets = computeTargets(session, new IntradayMomentum(DEFAULT_PARAMS));
    for (const { end } of session.days) {
      expect(targets.target[end - 1]).toBe(0);
    }
    const result = backtestRange(session, targets, PAPER_COST, null, null);
    for (const trade of result.trades) {
      const day = session.days.find((d) => d.day === trade.day)!;
      expect(trade.exitTs).toBeLessThanOrEqual(session.ts[day.end - 1]!);
      expect(trade.entryTs).toBeGreaterThan(session.ts[day.start]!);
    }
  });
});
