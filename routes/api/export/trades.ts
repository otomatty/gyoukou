import { trades } from "@schema";
import { defineHandler } from "void";
import { asc, db, eq } from "void/db";
import { dayKeyToIso } from "../../../src/core/time";

/** 取引の記録を CSV で書き出す(確定申告などの控え用)。 */
export const GET = defineHandler(async (c) => {
  const book = c.req.query("book") ?? "main";
  const rows = await db.select().from(trades).where(eq(trades.book, book)).orderBy(asc(trades.id));
  const header =
    "date,entry_time_utc,exit_time_utc,side,qty,entry_price,exit_price,cost_usd,pnl_usd";
  const lines = rows.map((t) =>
    [
      dayKeyToIso(t.day),
      new Date(t.entryTs).toISOString(),
      new Date(t.exitTs).toISOString(),
      t.side > 0 ? "long" : "short",
      t.qty,
      t.entryPrice,
      t.exitPrice,
      t.cost.toFixed(4),
      t.pnl.toFixed(4),
    ].join(","),
  );
  return new Response(`${[header, ...lines].join("\n")}\n`, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="trades-${book}.csv"`,
    },
  });
});
