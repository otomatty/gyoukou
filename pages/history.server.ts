import { dailyResults, journal } from "@schema";
import { defineHandler } from "void";
import type { InferProps } from "void";
import { and, asc, count, db, desc, eq, inArray, max } from "void/db";
import { env } from "cloudflare:workers";
import { paperStageDecision } from "../src/server/stage";
import { reasonLabel } from "../src/ui/format";

export type Props = InferProps<typeof loader>;

const PROBLEM_KINDS = ["risk", "incident"];
const KINDS = ["fill", ...PROBLEM_KINDS, "control", "day_end", "order_update"];

export const loader = defineHandler(async (c) => {
  const day = c.req.query("day");
  const requestedDay = day && /^\d{8}$/.test(day) ? Number(day) : null;
  const onlyProblems = c.req.query("only") === "problems";

  const problemCounts = db
    .select({
      count: count().as("problem_count"),
      latestId: max(journal.id).as("latest_id"),
    })
    .from(journal)
    .where(inArray(journal.kind, PROBLEM_KINDS))
    .groupBy(journal.day)
    .as("problem_counts");

  const [daily, journalDays, stage, problemRows] = await Promise.all([
    db.select().from(dailyResults).orderBy(asc(dailyResults.day)),
    db
      .select({ day: journal.day })
      .from(journal)
      .where(inArray(journal.kind, KINDS))
      .groupBy(journal.day)
      .orderBy(desc(journal.day))
      .limit(120),
    paperStageDecision((env as unknown as { DB: never }).DB),
    db
      .select({
        day: journal.day,
        kind: journal.kind,
        fields: journal.fields,
        count: problemCounts.count,
      })
      .from(problemCounts)
      .innerJoin(journal, eq(journal.id, problemCounts.latestId)),
  ]);
  const days = [...new Set([...daily.map((row) => row.day), ...journalDays.map((row) => row.day)])].sort(
    (a, b) => b - a,
  );
  const selectedDay =
    requestedDay !== null && days.includes(requestedDay) ? requestedDay : (days[0] ?? null);
  const rows =
    selectedDay === null
      ? []
      : await db
          .select()
          .from(journal)
          .where(and(eq(journal.day, selectedDay), inArray(journal.kind, KINDS)))
          .orderBy(desc(journal.ts), desc(journal.id))
          .limit(300);

  const problems = Object.fromEntries(
    problemRows.map((row) => {
      const fields = JSON.parse(row.fields) as Record<string, unknown>;
      const reason = row.kind === "risk" ? fields.reason : fields.type;
      const label = reasonLabel(reason ?? (row.kind === "risk" ? "リスクによる停止" : "異常"));
      return [row.day, { count: row.count, label }];
    }),
  );
  const records = rows.map((row) => ({
    ...row,
    fields: JSON.parse(row.fields) as Record<string, unknown>,
  }));
  return { daily, days, stage, problems, onlyProblems, selectedDay, records };
});
