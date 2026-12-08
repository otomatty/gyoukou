import { journal } from "@schema";
import { defineHandler } from "void";
import type { InferProps } from "void";
import { db, desc, inArray } from "void/db";

export type Props = InferProps<typeof loader>;

const KINDS = ["fill", "risk", "incident", "control", "day_end", "order_update"];

export const loader = defineHandler(async (c) => {
  const only = c.req.query("only");
  const kinds = only === "problems" ? ["risk", "incident"] : KINDS;
  const rows = await db
    .select()
    .from(journal)
    .where(inArray(journal.kind, kinds))
    .orderBy(desc(journal.id))
    .limit(300);
  return {
    only: only === "problems" ? "problems" : "all",
    records: rows.map((row) => ({
      id: row.id,
      ts: row.ts,
      day: row.day,
      book: row.book,
      kind: row.kind,
      fields: JSON.parse(row.fields) as Record<string, unknown>,
    })),
  };
});
