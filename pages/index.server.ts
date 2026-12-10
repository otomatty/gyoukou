import { fills, journal, liveBars } from "@schema";
import { env } from "cloudflare:workers";
import { defineHandler } from "void";
import type { InferProps } from "void";
import { and, asc, db, desc, eq, inArray } from "void/db";
import { z } from "zod";
import { Trader } from "../durable-objects/trader";
import { sessionCloseUtcMs, sessionOpenUtcMs } from "../src/core/time";
import { paperStageDecision } from "../src/server/stage";

export type Props = InferProps<typeof loader>;

export const loader = defineHandler(async () => {
  const trader = Trader.get("main");
  const [status, stage] = await Promise.all([
    trader.status(),
    paperStageDecision((env as unknown as { DB: never }).DB),
  ]);
  // 今日の取引日。取引時間外は、足が残っている最後の日を見せる。
  let day = status.session?.day ?? null;
  if (day === null) {
    const [latest] = await db
      .select({ day: liveBars.day })
      .from(liveBars)
      .where(eq(liveBars.symbol, status.symbol))
      .orderBy(desc(liveBars.ts))
      .limit(1);
    day = latest?.day ?? null;
  }
  if (day === null) {
    return {
      status,
      stage,
      day: null,
      openMs: 0,
      closeMs: 0,
      bars: [],
      decisions: [],
      fills: [],
      events: [],
    };
  }
  const bars = await db
    .select({ ts: liveBars.ts, close: liveBars.close, filled: liveBars.filled })
    .from(liveBars)
    .where(and(eq(liveBars.symbol, status.symbol), eq(liveBars.day, day)))
    .orderBy(asc(liveBars.ts));
  const dayFills = await db
    .select({
      ts: fills.ts,
      book: fills.book,
      qty: fills.qty,
      price: fills.price,
      reason: fills.reason,
    })
    .from(fills)
    .where(eq(fills.day, day))
    .orderBy(asc(fills.id));
  const decisionRows = await db
    .select({ ts: journal.ts, fields: journal.fields })
    .from(journal)
    .where(and(eq(journal.day, day), eq(journal.kind, "decision"), eq(journal.book, "main")))
    .orderBy(asc(journal.id));
  const eventRows = await db
    .select({ ts: journal.ts, book: journal.book, kind: journal.kind, fields: journal.fields })
    .from(journal)
    .where(
      and(
        eq(journal.day, day),
        inArray(journal.kind, ["fill", "risk", "incident", "control", "day_end"]),
      ),
    )
    .orderBy(desc(journal.id))
    .limit(40);
  return {
    status,
    stage,
    day,
    openMs: sessionOpenUtcMs(day),
    closeMs: sessionCloseUtcMs(day),
    bars: bars.map((bar) => ({ ts: bar.ts, close: bar.close, filled: bar.filled === 1 })),
    decisions: decisionRows.map((row) => {
      const f = JSON.parse(row.fields) as {
        upper: number | null;
        lower: number | null;
        target: number;
      };
      return { ts: row.ts, upper: f.upper, lower: f.lower, target: f.target };
    }),
    fills: dayFills,
    events: eventRows.map((row) => ({
      ts: row.ts,
      book: row.book,
      kind: row.kind,
      fields: JSON.parse(row.fields) as Record<string, unknown>,
    })),
  };
});

export const actions = {
  /** 新規の停止・再開、全決済、緊急停止、停止の解除。 */
  control: defineHandler.withValidator({
    body: z.object({ action: z.enum(["pause", "resume", "flatten", "kill", "reset"]) }),
  })(async (_c, { body }) => {
    await Trader.get("main").control(body.action);
  }),
  /** デモの仮の時刻を進める。 */
  demo: defineHandler.withValidator({
    body: z.object({ step: z.enum(["30m", "day", "reset"]) }),
  })(async (_c, { body }) => {
    const trader = Trader.get("main");
    if (body.step === "reset") {
      await trader.resetDemo();
    } else if (body.step === "day") {
      await trader.demoAdvance({ untilDayDone: true });
    } else {
      await trader.demoAdvance({ minutes: 30 });
    }
  }),
};
