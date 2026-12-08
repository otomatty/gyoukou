import { dailyResults, trades } from "@schema";
import { defineHandler } from "void";
import type { InferProps } from "void";
import { asc, db, desc } from "void/db";
import { env } from "cloudflare:workers";
import { paperStageDecision } from "../src/server/stage";

export type Props = InferProps<typeof loader>;

export const loader = defineHandler(async () => {
  const daily = await db.select().from(dailyResults).orderBy(asc(dailyResults.day));
  const recentTrades = await db.select().from(trades).orderBy(desc(trades.id)).limit(100);
  const stage = await paperStageDecision((env as unknown as { DB: never }).DB);
  return { daily, trades: recentTrades, stage };
});
