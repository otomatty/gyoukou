import { reports } from "@schema";
import { defineHandler } from "void";
import type { InferProps } from "void";
import { and, db, desc, eq } from "void/db";
import type { PowerRow } from "../src/core/research/nullcheck";
import type { ResearchReport } from "../src/core/research/report";

export type Props = InferProps<typeof loader>;

interface PowerReport {
  generatedAt: string;
  scenario?: string;
  seeds: number;
  days: number;
  oosDays: number;
  rows: Array<PowerRow>;
}

export const loader = defineHandler(async () => {
  const [research] = await db
    .select()
    .from(reports)
    .where(eq(reports.kind, "research"))
    .orderBy(desc(reports.id))
    .limit(1);
  const powerRows = await db
    .select()
    .from(reports)
    .where(and(eq(reports.kind, "power")))
    .orderBy(desc(reports.id))
    .limit(4);
  // 筋書きごとに、いちばん新しい報告だけを残す。
  const power: Array<PowerReport & { createdAt: number }> = [];
  for (const row of powerRows) {
    const body = JSON.parse(row.body) as PowerReport;
    if (!power.some((p) => (p.scenario ?? "basic") === (body.scenario ?? "basic"))) {
      power.push({ ...body, createdAt: row.createdAt });
    }
  }
  return {
    research: research
      ? { createdAt: research.createdAt, report: JSON.parse(research.body) as ResearchReport }
      : null,
    power,
  };
});
