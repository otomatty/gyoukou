/** 記録の保存先。Durable Object からは D1 に直接書く。テストではメモリに書く。 */

import type { Bar } from "../core/bars";
import type { EngineDailyRow, EngineTrade } from "../core/engine";
import type { JournalRecord } from "../core/journal";
import { nyDayAndMinute } from "../core/time";
import type { DayKey } from "../core/time";

export interface StoredBar extends Bar {
  filled: boolean;
}

export interface DayReconciliation {
  book: string;
  day: DayKey;
  expectedPnl: number | null;
  decisionMismatches: number;
}

export interface Store {
  appendJournal(records: Array<JournalRecord>): Promise<void>;
  saveBars(symbol: string, bars: Array<StoredBar>): Promise<void>;
  saveTrades(book: string, trades: Array<EngineTrade>): Promise<void>;
  saveDaily(book: string, rows: Array<EngineDailyRow>): Promise<void>;
  saveReconciliation(result: DayReconciliation): Promise<void>;
}

export class MemoryStore implements Store {
  journal: Array<JournalRecord> = [];
  bars: Array<StoredBar & { symbol: string }> = [];
  trades: Array<EngineTrade & { book: string }> = [];
  daily: Array<EngineDailyRow & { book: string }> = [];
  reconciliations: Array<DayReconciliation> = [];

  async appendJournal(records: Array<JournalRecord>): Promise<void> {
    this.journal.push(...records);
  }
  async saveBars(symbol: string, bars: Array<StoredBar>): Promise<void> {
    this.bars.push(...bars.map((bar) => ({ ...bar, symbol })));
  }
  async saveTrades(book: string, trades: Array<EngineTrade>): Promise<void> {
    this.trades.push(...trades.map((trade) => ({ ...trade, book })));
  }
  async saveDaily(book: string, rows: Array<EngineDailyRow>): Promise<void> {
    this.daily.push(...rows.map((row) => ({ ...row, book })));
  }
  async saveReconciliation(result: DayReconciliation): Promise<void> {
    this.reconciliations.push(result);
  }
}

/** D1 の最小限の形。Workers の型に頼らずに書けるようにする。 */
export interface D1Like {
  prepare(query: string): { bind(...values: Array<unknown>): unknown };
  batch(statements: Array<unknown>): Promise<unknown>;
}

const finite = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export class D1Store implements Store {
  constructor(private readonly db: D1Like) {}

  private async run(query: string, rows: Array<Array<unknown>>): Promise<void> {
    if (!rows.length) {
      return;
    }
    const statement = this.db.prepare(query);
    // D1 の1回のまとめ書きは 100 文までにする。
    for (let i = 0; i < rows.length; i += 100) {
      await this.db.batch(rows.slice(i, i + 100).map((row) => statement.bind(...row)));
    }
  }

  async appendJournal(records: Array<JournalRecord>): Promise<void> {
    await this.run(
      "INSERT INTO journal (ts, book, kind, day, fields) VALUES (?, ?, ?, ?, ?)",
      records.map((r) => [
        r.ts,
        r.book,
        r.kind,
        nyDayAndMinute(r.ts).day,
        JSON.stringify(r.fields),
      ]),
    );
    const fills = records.filter((r) => r.kind === "fill");
    await this.run(
      "INSERT INTO fills (ts, book, day, client_order_id, qty, price, commission, reason, ref_price, slippage_per_share) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      fills.map((r) => [
        r.ts,
        r.book,
        nyDayAndMinute(r.ts).day,
        String(r.fields.clientOrderId),
        Number(r.fields.qty),
        Number(r.fields.price),
        Number(r.fields.commission),
        String(r.fields.reason),
        finite(r.fields.refPrice),
        finite(r.fields.slippagePerShare),
      ]),
    );
  }

  async saveBars(symbol: string, bars: Array<StoredBar>): Promise<void> {
    await this.run(
      "INSERT OR REPLACE INTO live_bars (symbol, ts, day, open, high, low, close, volume, filled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      bars.map((bar) => [
        symbol,
        bar.ts,
        nyDayAndMinute(bar.ts).day,
        bar.open,
        bar.high,
        bar.low,
        bar.close,
        bar.volume,
        bar.filled ? 1 : 0,
      ]),
    );
  }

  async saveTrades(book: string, trades: Array<EngineTrade>): Promise<void> {
    await this.run(
      "INSERT INTO trades (book, day, entry_ts, exit_ts, side, qty, entry_price, exit_price, cost, pnl) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      trades.map((t) => [
        book,
        t.day,
        t.entryTs,
        t.exitTs,
        t.side,
        t.qty,
        t.entryPrice,
        t.exitPrice,
        t.cost,
        t.pnl,
      ]),
    );
  }

  async saveDaily(book: string, rows: Array<EngineDailyRow>): Promise<void> {
    await this.run(
      "INSERT OR REPLACE INTO daily_results (book, day, equity_start, pnl, equity_end, n_orders, n_fills, slippage_cost) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      rows.map((r) => [
        book,
        r.day,
        r.equityStart,
        r.pnl,
        r.equityEnd,
        r.nOrders,
        r.nFills,
        r.slippageCost,
      ]),
    );
  }

  async saveReconciliation(result: DayReconciliation): Promise<void> {
    await this.run(
      "UPDATE daily_results SET expected_pnl = ?, decision_mismatches = ? WHERE book = ? AND day = ?",
      [[result.expectedPnl, result.decisionMismatches, result.book, result.day]],
    );
  }
}
