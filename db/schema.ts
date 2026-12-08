import { index, integer, primaryKey, real, sqliteTable, text } from "void/schema-d1";

/** 判断・発注・約定・停止の記録。書き足すだけで、書き換えない。 */
export const journal = sqliteTable(
  "journal",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** 出来事の時刻(UTC、エポックミリ秒)。 */
    ts: integer("ts").notNull(),
    book: text("book").notNull(),
    kind: text("kind").notNull(),
    /** ニューヨークの日付(yyyymmdd)。 */
    day: integer("day").notNull(),
    fields: text("fields").notNull(),
  },
  (table) => [
    index("journal_day_idx").on(table.day, table.id),
    index("journal_kind_idx").on(table.kind, table.id),
  ],
);

export const fills = sqliteTable(
  "fills",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    ts: integer("ts").notNull(),
    book: text("book").notNull(),
    day: integer("day").notNull(),
    clientOrderId: text("client_order_id").notNull(),
    qty: integer("qty").notNull(),
    price: real("price").notNull(),
    commission: real("commission").notNull(),
    reason: text("reason").notNull(),
    /** スリッページを測る基準の価格(発注の次の足の始値)。 */
    refPrice: real("ref_price"),
    slippagePerShare: real("slippage_per_share"),
  },
  (table) => [index("fills_day_idx").on(table.day, table.id)],
);

export const trades = sqliteTable(
  "trades",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    book: text("book").notNull(),
    day: integer("day").notNull(),
    entryTs: integer("entry_ts").notNull(),
    exitTs: integer("exit_ts").notNull(),
    side: integer("side").notNull(),
    qty: integer("qty").notNull(),
    entryPrice: real("entry_price").notNull(),
    exitPrice: real("exit_price").notNull(),
    cost: real("cost").notNull(),
    pnl: real("pnl").notNull(),
  },
  (table) => [index("trades_day_idx").on(table.day, table.id)],
);

export const dailyResults = sqliteTable(
  "daily_results",
  {
    book: text("book").notNull(),
    day: integer("day").notNull(),
    equityStart: real("equity_start").notNull(),
    pnl: real("pnl").notNull(),
    equityEnd: real("equity_end").notNull(),
    nOrders: integer("n_orders").notNull(),
    nFills: integer("n_fills").notNull(),
    slippageCost: real("slippage_cost").notNull(),
    /** 引けのあと、確定した足(SIP)で再生した想定の損益。 */
    expectedPnl: real("expected_pnl"),
    /** 実時間の判断と、確定した足での判断が食い違った回数。 */
    decisionMismatches: integer("decision_mismatches"),
  },
  (table) => [primaryKey({ columns: [table.book, table.day] })],
);

/** 実時間で受け取った1分足。チャートと、あとからの突き合わせに使う。 */
export const liveBars = sqliteTable(
  "live_bars",
  {
    symbol: text("symbol").notNull(),
    ts: integer("ts").notNull(),
    day: integer("day").notNull(),
    open: real("open").notNull(),
    high: real("high").notNull(),
    low: real("low").notNull(),
    close: real("close").notNull(),
    volume: real("volume").notNull(),
    /** 欠けを直前の終値で補った足なら 1。 */
    filled: integer("filled").notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.symbol, table.ts] }),
    index("live_bars_day_idx").on(table.symbol, table.day),
  ],
);

/** 検証・研究の報告。コマンドで作って送る。 */
export const reports = sqliteTable(
  "reports",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    kind: text("kind").notNull(),
    createdAt: integer("created_at").notNull(),
    symbol: text("symbol").notNull(),
    datasetHash: text("dataset_hash"),
    verdict: text("verdict"),
    body: text("body").notNull(),
  },
  (table) => [index("reports_kind_idx").on(table.kind, table.id)],
);
