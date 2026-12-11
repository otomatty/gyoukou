import { Badge } from "@cloudflare/kumo/components/badge";
import { Banner } from "@cloudflare/kumo/components/banner";
import { LayerCard } from "@cloudflare/kumo/components/layer-card";
import { Table } from "@cloudflare/kumo/components/table";
import { Link } from "@void/react";
import { Fragment } from "react";
import type { ReactNode } from "react";
import type { Metrics } from "../src/core/metrics";
import type { GridRow } from "../src/core/research/report";
import { openingRangeVariantId } from "../src/core/strategy/opening-range-breakout";
import { LineChart } from "../src/ui/LineChart";
import { jstFull, num, pct, signedPct, signedUsd } from "../src/ui/format";
import type { Props } from "./validation.server";


const VERDICTS = {
  robust: { variant: "default", title: "検証に合格し、追加の点検もすべて通りました" },
  fragile: { variant: "alert", title: "検証には合格しましたが、追加の点検に通らない項目があります" },
  rejected: { variant: "error", title: "検証(gate-v2)に合格していません" },
} as const;


const BANNER_TITLE = "[&>div>div:first-child>p]:text-[16px] [&>div>div:first-child>p]:font-bold";
const TABLE = "text-sm [&_td]:px-2 [&_th]:px-2 [&_th]:text-sm";
const NUMBER_CELL = "text-right tabular-nums whitespace-nowrap";
const NOTE = "text-xs text-kumo-subtle";
const VALUES =
  "grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-sm [&>dt]:text-kumo-subtle [&>dd]:text-right";
const POWER_TITLE = "検証の道具そのものの点検";
const ruleSign = { min: "以上", max: "以下", gt: "より大きい" } as const;
const gateRatio = new Intl.NumberFormat("ja-JP", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 20,
});
const gatePercent = new Intl.NumberFormat("ja-JP", { style: "percent", maximumFractionDigits: 20 });
const atLeast = (value: number) => `${gateRatio.format(value)} 以上`;
const GATE_LABELS = new Map([
  ["sharpe", { label: "シャープ", format: num, threshold: atLeast }],
  ["tStat", { label: "t値", format: num, threshold: atLeast }],
  [
    "maxDrawdown",
    { label: "最大下落", format: pct, threshold: (value: number) => `${gatePercent.format(value)} 以内` },
  ],
  [
    "nTrades",
    { label: "取引数", format: (value: number) => num(value, 0), threshold: (value: number) => `${num(value, 0)} 回以上` },
  ],
  [
    "costScaledTotalReturn",
    {
      label: <>累積収益率<wbr />(コスト2倍)</>,
      format: signedPct,
      threshold: (value: number) => (value === 0 ? "プラス" : `${gatePercent.format(value)} 超`),
    },
  ],
]);

function returnColor(value: number) {
  return value > 0 ? "text-kumo-success" : value < 0 ? "text-kumo-danger" : "";
}

function signedNum(value: number, digits = 2) {
  const sign = Number.isFinite(value) ? (value > 0 ? "+" : value < 0 ? "−" : "") : "";
  return `${sign}${num(Math.abs(value), digits)}`;
}

const signedLogReturn = (value: number) => signedNum(value, 3);

function ReturnValue({ value, format }: { value: number; format: (value: number) => string }) {
  return <span className={returnColor(value)}>{format(value)}</span>;
}

function PassBadge({ passed }: { passed: boolean }) {
  return <Badge variant={passed ? "success" : "error"}>{passed ? "合格" : "不合格"}</Badge>;
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <LayerCard className="min-w-0">
      <LayerCard.Secondary>
        <h2 className="text-sm font-medium">{title}</h2>
      </LayerCard.Secondary>
      <LayerCard.Primary className="min-w-0 grow">{children}</LayerCard.Primary>
    </LayerCard>
  );
}

function Detail({
  title,
  summary,
  children,
}: {
  title: string;
  summary: ReactNode;
  children: ReactNode;
}) {
  return (
    <details className="border-b border-kumo-line last:border-b-0">
      <summary className="cursor-pointer py-3 text-sm marker:text-kumo-subtle">
        <span className="font-medium">{title}</span>
        <span className="ml-2 text-kumo-subtle">{summary}</span>
      </summary>
      <div className="flex min-w-0 flex-col gap-3 pb-3">{children}</div>
    </details>
  );
}

function MetricsRow({ label, m }: { label: string; m: Metrics }) {
  return (
    <Table.Row>
      <Table.Cell>{label}</Table.Cell>
      <Table.Cell className={`${NUMBER_CELL} ${returnColor(m.cagr)}`}>{signedPct(m.cagr)}</Table.Cell>
      <Table.Cell className={NUMBER_CELL}>{num(m.sharpe)}</Table.Cell>
      <Table.Cell className={NUMBER_CELL}>{num(m.tStat)}</Table.Cell>
      <Table.Cell className={NUMBER_CELL}>{pct(m.maxDrawdown)}</Table.Cell>
      <Table.Cell className={NUMBER_CELL}>{m.nTrades.toLocaleString("ja-JP")}</Table.Cell>
      <Table.Cell className={NUMBER_CELL}>{m.nDays.toLocaleString("ja-JP")}</Table.Cell>
    </Table.Row>
  );
}


export default function Validation({ research, reportList, power }: Props) {
  return (
    <div className="flex min-w-0 flex-col gap-4 text-kumo-default tabular-nums">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="text-xl font-semibold">検証</h1>
        {reportList.length >= 2 && (
          <nav aria-label="検証の報告を選ぶ" className="flex min-w-0 flex-wrap gap-2">
            {reportList.map(({ id, symbol, createdAt }) => (
              <Link
                key={id}
                href={`/validation?report=${id}`}
                aria-current={research?.id === id ? "true" : undefined}
                className="rounded-md border border-kumo-line px-2.5 py-1.5 text-sm wrap-anywhere text-kumo-link underline underline-offset-2 aria-[current=true]:bg-kumo-tint aria-[current=true]:font-semibold aria-[current=true]:text-kumo-default"
              >
                {symbol}({jstFull(createdAt)})
              </Link>
            ))}
          </nav>
        )}
      </div>
      {research ? (
        <Research key={research.id} data={research} power={power} />
      ) : (
        <>
          <Banner
            variant="secondary"
            className={BANNER_TITLE}
            title="実データでの検証の報告は、まだありません"
            description={
              <>
                1分足を取得して <code>pnpm cli research</code> を実行し、<code>pnpm cli publish</code>{" "}
                で送ると、ここに結果が出ます。手順は README にあります。
              </>
            }
          />
          {power.length > 0 && (
            <Card title={`${POWER_TITLE}(架空のデータ)`}>
              <PowerReports power={power} />
            </Card>
          )}
        </>
      )}
    </div>
  );
}

const scenarioLabel = (scenario?: string) =>
  scenario === "realistic" ? "実データと同じ長さ" : "短い期間";

function PowerReports({ power }: Pick<Props, "power">) {
  return power.map((p) => (
    <section key={p.scenario ?? "basic"} className="flex min-w-0 flex-col gap-2">
      <h3 className="text-sm font-medium">{POWER_TITLE}(架空のデータ、{scenarioLabel(p.scenario)})</h3>
      <p className={NOTE}>
        種を変えた架空の値動き {p.seeds} 本ずつ(全 {p.days} 日、うち検証期間 {p.oosDays}{" "}
        日)で、研究を丸ごと走らせた結果です。
        優位性のない筋書きでの合格は「偶然の合格」、仕込んだ筋書きでの合格は「見つけられた」ことを表します。
      </p>
      <div className="overflow-x-auto">
        <Table className={TABLE}>
          <Table.Header>
            <Table.Row>
              <Table.Head>筋書き</Table.Head>
              <Table.Head className={NUMBER_CELL}>シャープの平均</Table.Head>
              <Table.Head className={NUMBER_CELL}>シャープ 0.8 以上</Table.Head>
              <Table.Head className={NUMBER_CELL}>gate-v2 に合格</Table.Head>
              <Table.Head className={NUMBER_CELL}>追加の点検も合格</Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {p.rows.map((row) => (
              <Table.Row key={row.label}>
                <Table.Cell>{row.label}</Table.Cell>
                <Table.Cell className={NUMBER_CELL}>{num(row.meanSharpe)}</Table.Cell>
                <Table.Cell className={NUMBER_CELL}>{pct(row.naivePassRate, 0)}</Table.Cell>
                <Table.Cell className={NUMBER_CELL}>{pct(row.gatePassRate, 0)}</Table.Cell>
                <Table.Cell className={NUMBER_CELL}>{pct(row.robustPassRate, 0)}</Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
      </div>

    </section>
  ));
}

function GateChecks({ gate }: { gate: NonNullable<Props["research"]>["report"]["base"]["gate"] }) {
  return (
    <>
      <div className="overflow-x-auto">
        <Table className={`${TABLE} [&_td]:px-1.5 [&_th]:px-1.5 max-sm:table-fixed max-sm:[&_td]:px-1 max-sm:[&_th]:px-1`}>
          <Table.Header>
            <Table.Row>
              <Table.Head>条件</Table.Head>
              <Table.Head className={`${NUMBER_CELL} max-sm:w-16`}>値</Table.Head>
              <Table.Head className={`${NUMBER_CELL} max-sm:w-17`}>基準</Table.Head>
              <Table.Head className="whitespace-nowrap max-sm:w-15">判定</Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {Object.entries(gate.checks).map(([id, check]) => {
              const display = GATE_LABELS.get(id);
              const format = display?.format ?? num;
              const isReturn = id === "costScaledTotalReturn";
              return (
                <Table.Row key={id}>
                  <Table.Cell className="break-keep max-sm:wrap-break-word sm:min-w-[7em]">
                    {display?.label ?? id}
                  </Table.Cell>
                  <Table.Cell className={`${NUMBER_CELL} max-sm:wrap-break-word max-sm:whitespace-normal ${isReturn ? returnColor(check.value) : ""}`}>
                    {format(check.value)}
                  </Table.Cell>
                  <Table.Cell className={`${NUMBER_CELL} max-sm:wrap-break-word max-sm:whitespace-normal`}>
                    {display ? display.threshold(check.threshold) : num(check.threshold)}
                  </Table.Cell>
                  <Table.Cell className="whitespace-nowrap">
                    <PassBadge passed={check.passed} />
                  </Table.Cell>
                </Table.Row>
              );
            })}
          </Table.Body>
        </Table>
      </div>
      <p className={NOTE}>
        gate-v2: {gate.passed ? "合格" : `不合格(${gate.failed.join("、")})`}。
      </p>
    </>
  );
}

function StrategyGrid({ rows, baseId }: { rows: Array<GridRow>; baseId?: string }) {
  return (
    <div className="overflow-x-auto">
      <Table className={TABLE}>
        <Table.Header>
          <Table.Row>
            <Table.Head>設定</Table.Head>
            <Table.Head className={NUMBER_CELL}>戦略を決める期間のシャープ</Table.Head>
            <Table.Head className={NUMBER_CELL}>検証期間のシャープ</Table.Head>
            <Table.Head className={NUMBER_CELL}>取引数(検証期間)</Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.map((row) => (
            <Table.Row key={row.id} className={row.id === baseId ? "font-bold" : undefined}>
              <Table.Cell>{row.id}</Table.Cell>
              <Table.Cell className={NUMBER_CELL}>{signedNum(row.isSharpe)}</Table.Cell>
              <Table.Cell className={NUMBER_CELL}>{signedNum(row.oosSharpe)}</Table.Cell>
              <Table.Cell className={NUMBER_CELL}>{row.oosTrades.toLocaleString("ja-JP")}</Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table>
    </div>
  );
}

function Research({ data, power }: { data: NonNullable<Props["research"]>; power: Props["power"] }) {
  const { report } = data;
  const verdict = VERDICTS[report.scorecard.verdict];
  const s = report.significance;
  const oos = report.base.outOfSample;
  const { years, concentration } = report.breakdown;
  const { robustness, costs } = report;
  const { axes, params, strategy } = report.config;
  const momentum = !strategy || strategy === "intraday-momentum";
  const cell = (lookback: number, band: number, minutes: number, vwap: boolean) =>
    report.robustness.grid.find(
      (row) =>
        "lookbackDays" in row.params &&
        row.params.lookbackDays === lookback &&
        row.params.bandMult === band &&
        row.params.decisionEveryMin === minutes &&
        row.params.useVwap === vwap,
    );
  const maxAbs = Math.max(0.1, ...report.robustness.grid.map((row) => Math.abs(row.oosSharpe)));
  return (
    <>
      <Banner
        variant={verdict.variant}
        className={BANNER_TITLE}
        title={verdict.title}
        description={
          <span className="wrap-anywhere">
            {report.symbol}、{report.dataset.startDate}〜{report.dataset.endDate}(
            {report.dataset.nDays.toLocaleString("ja-JP")} 日、{report.dataset.nBars.toLocaleString("ja-JP")} 本)。
            検証期間は {report.config.oosStart} から。追加の点検は {report.scorecard.total} 項目中{" "}
            {report.scorecard.passed} 項目に合格。 報告の受信 {jstFull(data.createdAt)}(日本時間)。
          </span>
        }
      />

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card title={`合否の条件(${report.base.gate.gateVersion}。検証期間、コスト込み)`}>
          <GateChecks gate={report.base.gate} />
        </Card>
        <Card title="検証期間の資金の推移(開始を 1 とする)">
          <div className="min-w-0 overflow-x-clip">
            <LineChart
              ariaLabel="検証期間の資金の推移"
              width={288}
              height={180}
              points={report.equityCurve.map((point) => ({
                label: point.date.slice(0, 7),
                value: point.equity,
              }))}
              format={num}
            />
          </div>
        </Card>
      </div>

      <Card title={`追加の点検(${report.scorecard.version})`}>
        <div className="overflow-x-auto">
          <Table className={TABLE}>
            <Table.Header>
              <Table.Row>
                <Table.Head>項目</Table.Head>
                <Table.Head className={NUMBER_CELL}>値</Table.Head>
                <Table.Head className={NUMBER_CELL}>基準</Table.Head>
                <Table.Head>判定</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {report.scorecard.checks.map((check) => (
                <Table.Row key={check.id}>
                  <Table.Cell>
                    {check.label}
                    {check.group === "risk" ? "(リスクの目安。判定には使いません)" : ""}
                  </Table.Cell>
                  <Table.Cell className={NUMBER_CELL}>{num(check.value, 3)}</Table.Cell>
                  <Table.Cell className={NUMBER_CELL}>
                    {check.threshold} {ruleSign[check.rule]}
                  </Table.Cell>
                  <Table.Cell>
                    <PassBadge passed={check.passed} />
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
        <p className={NOTE}>
          項目と基準は、実データの結果を見る前に決めました。gate-v2 は変えていません。
        </p>
      </Card>

      <Card title="くわしい内訳">
        <Detail
          title="成績(コスト込み)"
          summary={
            <>
              検証期間: 年率 <ReturnValue value={oos.cagr} format={signedPct} />、シャープ {num(oos.sharpe)}、最大下落 {pct(oos.maxDrawdown)}
            </>
          }
        >
          <div className="overflow-x-auto">
            <Table className={TABLE}>
              <Table.Header>
                <Table.Row>
                  <Table.Head>期間</Table.Head>
                  <Table.Head className={NUMBER_CELL}>年率</Table.Head>
                  <Table.Head className={NUMBER_CELL}>シャープ</Table.Head>
                  <Table.Head className={NUMBER_CELL}>t値</Table.Head>
                  <Table.Head className={NUMBER_CELL}>最大下落</Table.Head>
                  <Table.Head className={NUMBER_CELL}>取引数</Table.Head>
                  <Table.Head className={NUMBER_CELL}>日数</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                <MetricsRow label="戦略を決める期間" m={report.base.inSample} />
                <MetricsRow label="検証期間" m={report.base.outOfSample} />
                <MetricsRow label="検証期間(コスト2倍)" m={report.base.outOfSampleCostScaled} />
                {report.alternatives.map((alt) => (
                  <MetricsRow key={alt.id} label={`検証期間・${alt.label}`} m={alt.oos} />
                ))}
              </Table.Body>
            </Table>
          </div>
          <p className={NOTE}>
            下の3行は結果を見る前に決めた別の形で、選ぶためではなく並べて記録するためのものです。
          </p>
        </Detail>
        <Detail
          title="偶然で出た成績ではないか"
          summary={`日の入れ替え検定の p 値 ${num(s.shuffle.pValue, 3)}、DSR ${pct(s.dsr, 1)}`}
        >
          <dl className={VALUES}>
            <dt>シャープ(90% の区間)</dt>
            <dd>
              {num(s.bootstrap.sharpe.point)}({num(s.bootstrap.sharpe.lo)} 〜{" "}
              {num(s.bootstrap.sharpe.hi)})
            </dd>
            <dt>年率の収益(90% の区間)</dt>
            <dd>
              <ReturnValue value={s.bootstrap.annReturn.point} format={signedPct} />(
              <ReturnValue value={s.bootstrap.annReturn.lo} format={signedPct} /> 〜{" "}
              <ReturnValue value={s.bootstrap.annReturn.hi} format={signedPct} />)
            </dd>
            <dt>最大下落(90% の区間)</dt>
            <dd>
              {pct(s.bootstrap.maxDrawdown.point)}({pct(s.bootstrap.maxDrawdown.lo)} 〜{" "}
              {pct(s.bootstrap.maxDrawdown.hi)})
            </dd>
            <dt>日の入れ替え検定の p 値</dt>
            <dd>{num(s.shuffle.pValue, 3)}</dd>
            <dt>真のシャープがプラスである確からしさ(PSR)</dt>
            <dd>{pct(s.psr, 1)}</dd>
            <dt>試した {s.nTrials} 通りで割り引いた確からしさ(DSR)</dt>
            <dd>{pct(s.dsr, 1)}</dd>
            <dt>過剰適合の確率(PBO、参考)</dt>
            <dd>{pct(report.robustness.pbo.pbo, 0)}</dd>
            <dt>60営業日で10%の下落に当たる確率</dt>
            <dd>{pct(report.risk.next60Days.probHit, 1)}</dd>
          </dl>
        </Detail>
        <Detail
          title="設定を少し変えても成り立つか"
          summary={`${robustness.grid.length} 通りのうち ${pct(robustness.fractionPositive, 0)} がプラス、中央値 ${num(robustness.medianOosSharpe)}`}
        >
          {momentum && "lookbackDays" in axes && "lookbackDays" in params ? (
            <>
              <h3 className="text-sm font-medium">設定を少し変えても成り立つか(検証期間のシャープ)</h3>
              <div className="overflow-x-auto">
                <Table className={TABLE}>
                  <Table.Header>
                    <Table.Row>
                      <Table.Head>過去の日数 / 幅の倍率</Table.Head>
                      {axes.decisionEveryMin.flatMap((minutes) =>
                        axes.useVwap.map((vwap) => (
                          <Table.Head className={NUMBER_CELL} key={`${minutes}-${vwap}`}>
                            {minutes}分・VWAP{vwap ? "あり" : "なし"}
                          </Table.Head>
                        )),
                      )}
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {axes.lookbackDays.flatMap((lookback) =>
                      axes.bandMult.map((band) => (
                        <Table.Row key={`${lookback}-${band}`}>
                          <Table.Cell>
                            {lookback}日 / {band}
                          </Table.Cell>
                          {axes.decisionEveryMin.flatMap((minutes) =>
                            axes.useVwap.map((vwap) => {
                              const row = cell(lookback, band, minutes, vwap);
                              const value = row?.oosSharpe ?? Number.NaN;
                              const isBase =
                                lookback === params.lookbackDays &&
                                band === params.bandMult &&
                                minutes === params.decisionEveryMin &&
                                vwap === params.useVwap;
                              return (
                                <Table.Cell
                                  key={`${minutes}-${vwap}`}
                                  className={`${NUMBER_CELL} ${isBase ? "font-bold ring-2 ring-kumo-strong ring-inset" : ""}`}
                                  style={
                                    Number.isFinite(value) && value !== 0
                                      ? {
                                          backgroundColor: `color-mix(in oklab, var(--color-kumo-${value > 0 ? "success" : "danger"}) ${Math.round((Math.abs(value) / maxAbs) * 45)}%, transparent)`,
                                        }
                                      : undefined
                                  }
                                >
                                  {signedNum(value)}
                                </Table.Cell>
                              );
                            }),
                          )}
                        </Table.Row>
                      )),
                    )}
                  </Table.Body>
                </Table>
              </div>
            </>
          ) : (
            <StrategyGrid
              rows={robustness.grid}
              baseId={"rangeMinutes" in params ? openingRangeVariantId(params) : undefined}
            />
          )}
          <p className={NOTE}>
            {momentum ? "枠で囲んだのが論文の設定です。" : "太字は基準の設定です。"}
            {report.robustness.grid.length} 通りのうち{" "}
            {pct(report.robustness.fractionPositive, 0)} がプラス、中央値は{" "}
            {num(report.robustness.medianOosSharpe)}。
            過去の窓で一番良い設定を選び直し続けた場合(ウォークフォワード)のシャープは{" "}
            {num(report.robustness.walkForward.sharpe)}、t値は{" "}
            {num(report.robustness.walkForward.tStat)}。
          </p>
          {report.comparisons?.map((comparison) => (
            <p className={NOTE} key={comparison.id}>
              {comparison.label}{" "}
              {comparison.correlation === null ? "計算できない" : num(comparison.correlation, 3)}(
              {comparison.days} 日)
            </p>
          ))}
        </Detail>
        <Detail
          title="年ごと(検証期間)"
          summary={`${years.length} 年のうち、マイナスは ${years.filter((year) => year.totalReturn < 0).length} 年`}
        >
          <div className="overflow-x-auto">
            <Table className={TABLE}>
              <Table.Header>
                <Table.Row>
                  <Table.Head className="text-left">年</Table.Head>
                  <Table.Head className={NUMBER_CELL}>収益率</Table.Head>
                  <Table.Head className={NUMBER_CELL}>シャープ</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {years.map((year) => (
                  <Table.Row key={year.year}>
                    <Table.Cell className="text-left">{year.year}</Table.Cell>
                    <Table.Cell className={`${NUMBER_CELL} ${returnColor(year.totalReturn)}`}>
                      {signedPct(year.totalReturn)}
                    </Table.Cell>
                    <Table.Cell className={NUMBER_CELL}>{num(year.sharpe)}</Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          </div>
        </Detail>
        <Detail
          title="利益の偏りと、買い・売り"
          summary={
            <>
              最も良い 10日を除いた対数収益の合計 <ReturnValue value={concentration.withoutTop10} format={signedLogReturn} />(全体{" "}
              <ReturnValue value={concentration.totalLogReturn} format={signedLogReturn} />)
            </>
          }
        >
          <dl className={VALUES}>
            <dt>対数収益の合計</dt>
            <dd>
              <ReturnValue value={concentration.totalLogReturn} format={signedLogReturn} />
            </dd>
            <dt>最も良い 10日を除く</dt>
            <dd>
              <ReturnValue value={concentration.withoutTop10} format={signedLogReturn} />
            </dd>
            <dt>最も良い 20日を除く</dt>
            <dd>
              <ReturnValue value={concentration.withoutTop20} format={signedLogReturn} />
            </dd>
            <dt>利益の半分を稼いだ日数</dt>
            <dd>{concentration.daysForHalfOfGain} 日</dd>
            {report.breakdown.sides.map((side) => (
              <Fragment key={side.side}>
                <dt>
                  {side.side === "long" ? "買い" : "売り"}({side.trades.toLocaleString("ja-JP")} 回、勝率{" "}
                  {pct(side.winRate, 1)})
                </dt>
                <dd>
                  <ReturnValue value={side.pnl} format={signedUsd} />
                </dd>
              </Fragment>
            ))}
          </dl>
        </Detail>
        <Detail
          title="コストの前提を変えると"
          summary={`${costs.length} 通りの前提のうち、年率がプラスなのは ${costs.filter((row) => row.oos.cagr > 0).length} 通り`}
        >
          <div className="overflow-x-auto">
            <Table className={TABLE}>
              <Table.Header>
                <Table.Row>
                  <Table.Head>前提</Table.Head>
                  <Table.Head className={NUMBER_CELL}>年率</Table.Head>
                  <Table.Head className={NUMBER_CELL}>シャープ</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {costs.map((row) => (
                  <Table.Row key={row.label}>
                    <Table.Cell>{row.label}</Table.Cell>
                    <Table.Cell className={`${NUMBER_CELL} ${returnColor(row.oos.cagr)}`}>
                      {signedPct(row.oos.cagr)}
                    </Table.Cell>
                    <Table.Cell className={NUMBER_CELL}>{num(row.oos.sharpe)}</Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          </div>
        </Detail>
        {power.length > 0 && (
          <Detail
            title={`${POWER_TITLE}(架空のデータ)`}
            summary={`${power.length} 本(${[...new Set(power.map((p) => scenarioLabel(p.scenario)))].join(" / ")})`}
          >
            <PowerReports power={power} />
          </Detail>
        )}
      </Card>
      <p className={`${NOTE} wrap-anywhere`}>データの指紋(SHA-256): {report.dataset.hash}</p>
    </>
  );
}
