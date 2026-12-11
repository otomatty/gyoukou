/**
 * コマンド。検証と研究は Node.js で動かす(足が100万本を超えるので、Workers の外で計算する)。
 *
 *   pnpm cli check                         Alpaca への接続を確かめる
 *   pnpm cli fetch --symbol SPY --start 2016-01-01 --end 2026-11-30 --out data/SPY_1min.csv.gz
 *   pnpm cli validate --bars data/SPY_1min.csv.gz --oos-start 2021-01-01
 *   pnpm cli validate --bars data/SPY_1min.csv.gz --final-check
 *   pnpm cli research --bars data/SPY_1min.csv.gz --oos-start 2021-01-01 --out reports/research.json
 *   pnpm cli validate --strategy orb --bars data/SPY_1min.csv.gz --oos-start 2021-01-01
 *   pnpm cli research --strategy orb --bars data/SPY_1min.csv.gz --oos-start 2021-01-01 --out reports/orb.json
 *   pnpm cli paper --bars data/SPY_1min.csv.gz --start 2021-01-04 --journal reports/paper.jsonl
 *   pnpm cli nullcheck --seeds 20 --days 500 --oos-days 300
 *   pnpm cli nullcheck --strategy orb --seeds 20 --days 500 --oos-days 300
 *   pnpm cli power --seeds 20 --days 750 --oos-days 500 --out reports/power.json
 *   pnpm cli publish --report reports/research.json --url https://<アプリ> (REPORT_TOKEN を環境変数で渡す)
 *
 * research と paper は、--symbol を省略すると足のファイル名(例: SPY_1min.csv.gz)から銘柄を決める。
 * ファイル名から決められない場合は --symbol で指定する。
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import type { ParseArgsConfig } from "node:util";
import { AlpacaClient } from "../src/core/alpaca/client";
import { fetchBarsRange, fillMissingMinutes } from "../src/core/alpaca/data";
import { toSessionSeries, validateBars } from "../src/core/bars";
import { SimBroker } from "../src/core/broker/sim";
import { PAPER_COST } from "../src/core/cost";
import type { CostModel } from "../src/core/cost";
import { TradingEngine } from "../src/core/engine";
import { judgeFinalCheck } from "../src/core/holdout";
import type { Journal } from "../src/core/journal";
import type { Metrics } from "../src/core/metrics";
import { replay } from "../src/core/replay";
import { runNullcheck, runPowerAnalysis } from "../src/core/research/nullcheck";
import type { PowerScenario } from "../src/core/research/nullcheck";
import { runResearch } from "../src/core/research/report";
import { DEFAULT_RISK_LIMITS, DISABLED_RISK_LIMITS, RiskManager } from "../src/core/risk";
import { computeTargets } from "../src/core/signals";
import { MOMENTUM_FAMILY, ORB_FAMILY } from "../src/core/strategy/family";
import { DEFAULT_PARAMS, IntradayMomentum } from "../src/core/strategy/intraday-momentum";
import { makeBars } from "../src/core/synthetic";
import { dayKeyToIso, isoToDayKey } from "../src/core/time";
import { backtestRange, runValidation } from "../src/core/validation";
import { loadEnvFiles } from "./env";
import { prepareHoldout } from "./holdout";
import { readBarsFile, readJson, writeBarsFile, writeJson } from "./io";
import { resolveSymbol } from "./symbol";

const pct = (value: number) => `${(value * 100).toFixed(2)}%`;
const num = (value: number, digits = 2) => (Number.isFinite(value) ? value.toFixed(digits) : "—");

function alpacaFromEnv(): AlpacaClient {
  const paths = loadEnvFiles();
  if (paths.length > 0) {
    console.error(`鍵を探した .env: ${paths.join(", ")}`);
  }
  // 鍵は環境変数から読む。通信の途中で鍵が付けられる環境では、設定しなくてよい。
  return new AlpacaClient({
    keyId: process.env.ALPACA_API_KEY_ID,
    secretKey: process.env.ALPACA_API_SECRET_KEY,
    tradingUrl: process.env.ALPACA_TRADING_URL,
    dataUrl: process.env.ALPACA_DATA_URL,
  });
}

function paramsFrom(values: Record<string, unknown>) {
  return {
    ...DEFAULT_PARAMS,
    allowShort: !(values["no-short"] || values["long-only"]),
    useVwap: !values["no-vwap"],
  };
}

function researchStrategy(values: Record<string, unknown>) {
  switch (values.strategy ?? "momentum") {
    case "momentum":
      return { strategy: MOMENTUM_FAMILY.name, params: paramsFrom(values) };
    case "orb":
      if (values["no-vwap"]) {
        throw new Error("--no-vwap は --strategy momentum で使えます");
      }
      return {
        strategy: ORB_FAMILY.name,
        params: {
          ...ORB_FAMILY.defaultParams,
          allowShort: !(values["no-short"] || values["long-only"]),
        },
      };
    default:
      throw new Error("--strategy は momentum または orb を指定してください");
  }
}

function metricsTable(rows: Array<[string, Metrics]>): string {
  const header = "期間                     年率      シャープ  t値    最大下落  取引数  総コスト";
  const lines = rows.map(
    ([label, m]) =>
      `${label.padEnd(20, " ")} ${pct(m.cagr).padStart(9)} ${num(m.sharpe).padStart(8)} ${num(m.tStat).padStart(6)} ${pct(m.maxDrawdown).padStart(9)} ${String(m.nTrades).padStart(6)} ${num(m.totalCost, 0).padStart(9)}`,
  );
  return [header, ...lines].join("\n");
}

async function check(): Promise<void> {
  const client = alpacaFromEnv();
  const clock = await client.getClock();
  console.log(
    `取引 API: つながりました(市場は${clock.is_open ? "開いています" : "閉じています"}、次の寄り付き ${clock.next_open})`,
  );
  const account = await client.getAccount();
  console.log(
    `口座: ${account.status}、ペーパー口座の資金 ${account.equity} USD、空売り ${account.shorting_enabled ? "可" : "不可"}`,
  );
  const end = Date.now() - 20 * 60_000;
  const bars = await client.getBars({
    symbol: "SPY",
    start: new Date(end - 5 * 86_400_000).toISOString(),
    end: new Date(end).toISOString(),
    feed: "sip",
    maxBars: 5,
  });
  console.log(`データ API: つながりました(SPY の1分足を ${bars.length} 本取得)`);
}

async function fetchCommand(values: Record<string, unknown>): Promise<void> {
  const symbol = String(values.symbol ?? "SPY");
  const start = isoToDayKey(String(values.start));
  const end = isoToDayKey(String(values.end));
  const out = String(values.out ?? `data/${symbol}_1min.csv.gz`);
  const raw = await fetchBarsRange(alpacaFromEnv(), symbol, start, end, {
    feed: (values.feed as "sip" | "iex" | undefined) ?? "sip",
    // 無料プランは直近15分の SIP の足を取得できないので、手前で止める。
    endBeforeMs: Date.now() - 16 * 60_000,
    onMonth: (first, last, count) =>
      console.error(`${dayKeyToIso(first)}〜${dayKeyToIso(last)}: ${count} 本`),
  });
  const { bars, filled } = fillMissingMinutes(raw);
  writeBarsFile(out, bars);
  console.log(`${out} に ${bars.length} 本を保存しました(欠けを補った足 ${filled} 本)`);
  console.log(JSON.stringify(validateBars(bars)));
}

async function validateCommand(values: Record<string, unknown>): Promise<void> {
  const { strategy, params } = researchStrategy(values);
  const { bars, start, warning, finalCheck } = prepareHoldout(
    readBarsFile(String(values.bars)),
    "oos-start",
    values,
  );
  if (warning) {
    console.error(warning);
  }
  const report = await runValidation(bars, params, PAPER_COST, start, {
    initialEquity: Number(values["initial-equity"] ?? 100_000),
    strategy,
  });
  console.log(
    metricsTable([
      ["戦略を決める期間", report.metrics.inSample],
      ["検証期間", report.metrics.outOfSample],
      ["検証期間(コスト2倍)", report.metrics.outOfSampleCostScaled],
    ]),
  );
  console.log(
    `${report.gateVersion}${finalCheck ? "(参考。最後の確認の判定には使いません)" : ""}: ${report.gate.passed ? "合格" : `不合格(${report.gate.failed.join(", ")})`}`,
  );
  if (finalCheck) {
    const decision = judgeFinalCheck(report.metrics.outOfSample);
    console.log(
      `${decision.version}(最後の確認): ${decision.passed ? "合格" : "不合格"}(取っておく期間のシャープ ${String(decision.sharpe)})`,
    );
    console.log(
      `取っておく期間の足は ${dayKeyToIso(finalCheck.firstDay)}〜${dayKeyToIso(finalCheck.lastDay)} です。結果と実施日、期間を docs/research-ledger.md に記録してください。`,
    );
  }
  if (values.out) {
    writeJson(String(values.out), report);
  }
}

async function researchCommand(values: Record<string, unknown>, symbol: string): Promise<void> {
  const selected = researchStrategy(values);
  const { bars, start, warning } = prepareHoldout(
    readBarsFile(String(values.bars)),
    "oos-start",
    values,
  );
  if (warning) {
    console.error(warning);
  }
  const started = Date.now();
  const report = await runResearch(bars, {
    ...selected,
    symbol,
    cost: PAPER_COST,
    oosStart: start,
    seed: Number(values.seed ?? 1),
  });
  console.log(
    metricsTable([
      ["戦略を決める期間", report.base.inSample],
      ["検証期間", report.base.outOfSample],
      ["検証期間(コスト2倍)", report.base.outOfSampleCostScaled],
    ]),
  );
  console.log(
    `\n追加の点検(${report.scorecard.version}): ${report.scorecard.passed}/${report.scorecard.total} → ${report.scorecard.verdict}`,
  );
  for (const c of report.scorecard.checks) {
    const sign = c.rule === "min" ? "≥" : c.rule === "max" ? "≤" : ">";
    console.log(
      `  ${c.passed ? "○" : "×"} ${c.label}: ${num(c.value, 3)}(基準 ${sign} ${c.threshold})`,
    );
  }
  for (const comparison of report.comparisons ?? []) {
    const correlation = comparison.correlation === null ? "計算できない" : num(comparison.correlation, 3);
    console.log(`  ${comparison.label} ${correlation}(${comparison.days} 日)`);
  }
  console.log(`\n計算時間 ${((Date.now() - started) / 1000).toFixed(1)} 秒`);
  const out = String(values.out ?? "reports/research.json");
  writeJson(out, report);
  console.log(`${out} に保存しました`);
}

class FileJournal implements Journal {
  constructor(private readonly path: string | null) {
    if (path) {
      mkdirSync(dirname(path), { recursive: true });
    }
  }
  write(record: { kind: string; ts: number; book: string; fields: Record<string, unknown> }): void {
    if (!this.path) {
      return;
    }
    const line = JSON.stringify({
      kind: record.kind,
      ts: new Date(record.ts).toISOString(),
      book: record.book,
      ...record.fields,
    });
    appendFileSync(this.path, `${line}\n`);
  }
}

async function paperCommand(values: Record<string, unknown>, symbol: string): Promise<void> {
  const { bars, start, warning } = prepareHoldout(readBarsFile(String(values.bars)), "start", values);
  if (warning) {
    console.error(warning);
  }
  const session = toSessionSeries(bars);
  const end = values.end ? isoToDayKey(String(values.end)) : undefined;
  const params = paramsFrom(values);
  const cost: CostModel = PAPER_COST;
  const limits = values["no-risk-limits"]
    ? DISABLED_RISK_LIMITS
    : {
        ...DEFAULT_RISK_LIMITS,
        dailyLossPct: Number(values["daily-loss-pct"] ?? DEFAULT_RISK_LIMITS.dailyLossPct),
        maxDrawdownPct: Number(values["max-drawdown-pct"] ?? DEFAULT_RISK_LIMITS.maxDrawdownPct),
        maxOrdersPerDay: Number(
          values["max-orders-per-day"] ?? DEFAULT_RISK_LIMITS.maxOrdersPerDay,
        ),
      };
  const build = (risk: RiskManager, journal?: Journal) =>
    new TradingEngine(
      { bookId: "replay", symbol, capital: 100_000 },
      { strategy: new IntradayMomentum(params), broker: new SimBroker(cost), risk, journal },
    );

  const limited = build(
    new RiskManager(limits),
    new FileJournal(values.journal ? String(values.journal) : null),
  );
  await replay(session, limited, { start, end });
  const pnl = limited.daily.reduce((sum, row) => sum + row.pnl, 0);
  console.log("制限ありの結果");
  console.log(
    `  日数 ${limited.daily.length}、合計損益 ${num(pnl)} USD、取引数 ${limited.trades.length}、最大下落 ${pct(limited.risk.state.maxDrawdown)}`,
  );
  console.log(`  リスクの記録 ${JSON.stringify(limited.riskCounts)}`);

  const free = build(new RiskManager(DISABLED_RISK_LIMITS));
  await replay(session, free, { start, end });
  const targets = computeTargets(session, new IntradayMomentum(params));
  const expected = backtestRange(session, targets, cost, start, end ?? null);
  const byDay = new Map(expected.daily.map((row) => [row.day, row]));
  let mismatches = 0;
  for (const row of free.daily) {
    const want = byDay.get(row.day);
    // 欠けのある日は、バックテストは丸ごと見送り、再生は欠けの前まで売買するので比べない。
    if (!want || !want.tradable) {
      continue;
    }
    if (Math.abs(row.pnl - want.pnl) > 1e-6) {
      mismatches++;
    }
  }
  console.log("仕組みの確認(制限なしの再生とバックテストの突き合わせ)");
  console.log(`  ${mismatches === 0 ? "一致しました" : `不一致 ${mismatches} 日`}`);
  if (mismatches) {
    process.exitCode = 1;
  }
}

const POWER_SCENARIOS: Array<PowerScenario> = [
  { label: "優位性なし(ランダムウォーク)", synthetic: {} },
  { label: "優位性なし(荒れた日が続く)", synthetic: { volOfVol: 0.25 } },
  { label: "優位性なし(上昇の傾向だけ)", synthetic: { driftPerDay: 0.0004, volOfVol: 0.25 } },
  {
    label: "強い優位性を仕込む(シャープ 約3)",
    synthetic: { trendDays: 0.12, trendStrength: 0.12, volOfVol: 0.25 },
  },
  {
    label: "とても強い優位性を仕込む(シャープ 約5)",
    synthetic: { trendDays: 0.2, trendStrength: 0.15, volOfVol: 0.25 },
  },
];

/** 実データと同じ長さ(検証期間 約6年)で、現実にありそうな強さの優位性を仕込む筋書き。 */
const REALISTIC_SCENARIOS: Array<PowerScenario> = [
  { label: "優位性なし(荒れた日が続く)", synthetic: { volOfVol: 0.25 } },
  {
    label: "真のシャープ 約0.6 の優位性",
    synthetic: { trendDays: 0.12, trendStrength: 0.045, volOfVol: 0.25 },
  },
  {
    label: "真のシャープ 約1.2 の優位性",
    synthetic: { trendDays: 0.12, trendStrength: 0.068, volOfVol: 0.25 },
  },
];

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const strings = [
    "symbol",
    "start",
    "end",
    "out",
    "feed",
    "bars",
    "oos-start",
    "initial-equity",
    "seed",
    "journal",
    "daily-loss-pct",
    "max-drawdown-pct",
    "max-orders-per-day",
    "days",
    "trend-days",
    "seeds",
    "oos-days",
    "url",
    "report",
    "kind",
    "scenario",
  ];
  const options: NonNullable<ParseArgsConfig["options"]> = {
    ...Object.fromEntries(strings.map((name) => [name, { type: "string" as const }])),
    "no-short": { type: "boolean" },
    "long-only": { type: "boolean" },
    "no-vwap": { type: "boolean" },
    "no-risk-limits": { type: "boolean" },
  };
  if (command === "validate") {
    options["final-check"] = { type: "boolean" };
  }
  if (command === "validate" || command === "research" || command === "nullcheck") {
    options.strategy = { type: "string" };
  }
  const parsed = parseArgs({ args: rest, strict: true, options });
  const values = parsed.values as Record<string, string | boolean | undefined>;
  switch (command) {
    case "check":
      return check();
    case "fetch":
      return fetchCommand(values);
    case "validate":
      return validateCommand(values);
    case "research":
    case "paper": {
      const { symbol, warning } = resolveSymbol(values);
      if (warning) {
        console.error(warning);
      }
      return command === "research"
        ? researchCommand(values, symbol)
        : paperCommand(values, symbol);
    }
    case "demo": {
      const days = Number(values.days ?? 500);
      const bars = makeBars({
        days,
        seed: Number(values.seed ?? 1),
        trendDays: Number(values["trend-days"] ?? 0),
      });
      if (values.bars) {
        writeBarsFile(String(values.bars), bars);
      }
      const session = toSessionSeries(bars);
      const oosStart = session.days[Math.floor(days * 0.6)]!.day;
      const report = await runValidation(bars, paramsFrom(values), PAPER_COST, oosStart);
      console.log(
        metricsTable([
          ["戦略を決める期間", report.metrics.inSample],
          ["検証期間", report.metrics.outOfSample],
        ]),
      );
      console.log(
        `${report.gateVersion}: ${report.gate.passed ? "合格" : `不合格(${report.gate.failed.join(", ")})`}`,
      );
      if (values.out) {
        writeJson(String(values.out), report);
      }
      return;
    }
    case "nullcheck": {
      const { strategy, params } = researchStrategy(values);
      const result = await runNullcheck(
        Number(values.seeds ?? 20),
        Number(values.days ?? 500),
        Number(values["oos-days"] ?? 300),
        params,
        PAPER_COST,
        strategy,
      );
      if (strategy === ORB_FAMILY.name) {
        console.log(`戦略: ${strategy}`);
      }
      console.log(
        `種 ${result.nSeeds} 本: コスト込みのシャープ 平均 ${num(result.sharpe.mean)}、標準偏差 ${num(result.sharpe.std)}、最小 ${num(result.sharpe.min)}、最大 ${num(result.sharpe.max)}`,
      );
      console.log(
        `コスト抜きのシャープの平均 ${num(result.zeroCostSharpeMean)}、gate-v2 の合格 ${result.nPassed} 本`,
      );
      return;
    }
    case "power": {
      const scenarios = values.scenario === "realistic" ? REALISTIC_SCENARIOS : POWER_SCENARIOS;
      const rows = await runPowerAnalysis(scenarios, {
        seeds: Number(values.seeds ?? 20),
        days: Number(values.days ?? 750),
        oosDays: Number(values["oos-days"] ?? 500),
        onProgress: (label, seed) => process.stderr.write(`\r${label} ${seed + 1}   `),
      });
      process.stderr.write("\n");
      for (const row of rows) {
        console.log(
          `${row.label}: シャープの平均 ${num(row.meanSharpe)}、シャープ0.8以上 ${pct(row.naivePassRate)}、gate-v2 合格 ${pct(row.gatePassRate)}、追加の点検も合格 ${pct(row.robustPassRate)}`,
        );
      }
      const out = String(values.out ?? "reports/power.json");
      writeJson(out, {
        generatedAt: new Date().toISOString(),
        scenario: String(values.scenario ?? "basic"),
        seeds: Number(values.seeds ?? 20),
        days: Number(values.days ?? 750),
        oosDays: Number(values["oos-days"] ?? 500),
        rows,
      });
      return;
    }
    case "publish": {
      const token = process.env.REPORT_TOKEN;
      if (!token) {
        throw new Error("環境変数 REPORT_TOKEN を設定してください");
      }
      const kind = String(values.kind ?? "research");
      const response = await fetch(`${String(values.url).replace(/\/$/, "")}/api/reports`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ kind, report: readJson(String(values.report)) }),
      });
      if (!response.ok) {
        throw new Error(`送信に失敗しました(HTTP ${response.status}): ${await response.text()}`);
      }
      console.log("送信しました");
      return;
    }
    default:
      console.error(
        "使い方: pnpm cli <check|fetch|validate|research|paper|demo|nullcheck|power|publish> [オプション]",
      );
      process.exitCode = 2;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
