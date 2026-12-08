import { reports } from "@schema";
import { defineHandler } from "void";
import { db, desc } from "void/db";
import { env } from "void/env";
import { HTTPException } from "hono/http-exception";

const KINDS = new Set(["research", "power", "validation"]);

function sameText(a: string, b: string): boolean {
  // 長さと中身を、途中で打ち切らずに比べる。
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/** コマンド(pnpm cli publish)から、検証・研究の報告を受け取る。 */
export const POST = defineHandler(async (c) => {
  const token = env.REPORT_TOKEN;
  const given = (c.req.header("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token || !given || !sameText(given, token)) {
    throw new HTTPException(401, { message: "合言葉が違います" });
  }
  const body = await c.req.json<{ kind?: string; report?: Record<string, unknown> }>();
  if (!body.kind || !KINDS.has(body.kind) || !body.report || typeof body.report !== "object") {
    throw new HTTPException(400, { message: "kind と report を送ってください" });
  }
  const text = JSON.stringify(body.report);
  if (text.length > 1_500_000) {
    throw new HTTPException(413, { message: "報告が大きすぎます" });
  }
  const report = body.report as {
    symbol?: string;
    dataset?: { hash?: string };
    scorecard?: { verdict?: string };
    gate?: { passed?: boolean };
  };
  const [row] = await db
    .insert(reports)
    .values({
      kind: body.kind,
      createdAt: Date.now(),
      symbol: report.symbol ?? "SPY",
      datasetHash: report.dataset?.hash ?? null,
      verdict:
        report.scorecard?.verdict ??
        (report.gate ? (report.gate.passed ? "passed" : "failed") : null),
      body: text,
    })
    .returning({ id: reports.id });
  return { id: row?.id };
});

export const GET = defineHandler(async () => {
  return db
    .select({
      id: reports.id,
      kind: reports.kind,
      createdAt: reports.createdAt,
      symbol: reports.symbol,
      verdict: reports.verdict,
    })
    .from(reports)
    .orderBy(desc(reports.id))
    .limit(50);
});
