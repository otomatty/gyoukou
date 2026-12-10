import { Badge } from "@cloudflare/kumo/components/badge";
import { LinkButton } from "@cloudflare/kumo/components/button";
import { LayerCard } from "@cloudflare/kumo/components/layer-card";
import { Switch } from "@cloudflare/kumo/components/switch";
import { Table } from "@cloudflare/kumo/components/table";
import { Link, useRouter } from "@void/react";
import { LineChart } from "../src/ui/LineChart";
import { describeEvent, isoDay, num, ny, signedUsd, usd } from "../src/ui/format";
import type { Props } from "./history.server";

const EMPTY_DAYS = "まだ1日も終わっていません。引けのあとに、その日の成績がここに並びます。";
const CARD_GRID = "grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]";
const NUMBER_CELL = "text-right tabular-nums whitespace-nowrap";
const NOTE = "text-xs text-kumo-subtle";

const pnlColor = (value: number) =>
  value > 0 ? "text-kumo-success" : value < 0 ? "text-kumo-danger" : "";

export default function History({ daily, stage, problems, onlyProblems, selectedDay, records }: Props) {
  const router = useRouter();
  const main = daily.filter((row) => row.book === "main");
  const first = main[0];
  const latest = main.at(-1);
  const change = first && latest ? latest.equityEnd - first.equityStart : 0;
  const passedCount = stage.checks.filter((check) => check.passed).length;
  const days = [...new Set(daily.map((row) => row.day))].reverse();
  const visibleDays = (onlyProblems ? days.filter((day) => problems[day]) : days).slice(0, 120);
  const byKey = new Map(daily.map((row) => [`${row.book}:${row.day}`, row]));
  const selectedMain = byKey.get(`main:${selectedDay}`);
  const selectedShadow = byKey.get(`shadow:${selectedDay}`);

  return (
    <div className="flex flex-col gap-4 text-kumo-default">
      <h1 className="text-xl font-semibold">ふり返り</h1>

      <div className={CARD_GRID}>
        <LayerCard className="min-w-0">
          <LayerCard.Secondary className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <h2 className="text-sm font-medium">次の段階(少額の実弾)へ進む条件({stage.version})</h2>
            <p className={`text-sm tabular-nums ${stage.passed ? "text-kumo-success" : "text-kumo-subtle"}`}>
              {stage.passed
                ? "すべて満たしています。少額の実弾へ進めます"
                : `${stage.checks.length} つのうち ${passedCount} つを満たしています`}
            </p>
          </LayerCard.Secondary>
          <LayerCard.Primary className="min-w-0 grow">
            <div className="overflow-x-auto">
              <Table className="text-sm [&_td]:px-1.5 [&_th]:px-1.5 [&_th]:text-sm max-sm:table-fixed max-sm:[&_td]:px-1 max-sm:[&_th]:px-1">
                <Table.Header>
                  <Table.Row>
                    <Table.Head>条件</Table.Head>
                    <Table.Head className={`${NUMBER_CELL} max-sm:w-16`}>いまの値</Table.Head>
                    <Table.Head className={`${NUMBER_CELL} max-sm:w-14`}>基準</Table.Head>
                    <Table.Head className="whitespace-nowrap max-sm:w-15">判定</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {stage.checks.map((check) => (
                    <Table.Row key={check.id}>
                      <Table.Cell className="whitespace-normal sm:wrap-anywhere">{check.label}</Table.Cell>
                      <Table.Cell className={`${NUMBER_CELL} max-sm:wrap-break-word max-sm:whitespace-normal`}>
                        {check.value === null
                          ? "まだ測れません"
                          : num(check.value, check.id === "days" || check.id === "incidents" ? 0 : 4)}
                      </Table.Cell>
                      <Table.Cell className={`${NUMBER_CELL} max-sm:wrap-break-word max-sm:whitespace-normal`}>
                        {check.id === "days"
                          ? "60 以上"
                          : check.id === "incidents"
                            ? "0 件"
                            : check.id === "tracking"
                              ? "−2 以上"
                              : `${check.threshold} 以下`}
                      </Table.Cell>
                      <Table.Cell className="whitespace-nowrap">
                        <Badge variant={check.passed ? "success" : "secondary"}>
                          {check.passed ? "満たす" : "まだ"}
                        </Badge>
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
            </div>
          </LayerCard.Primary>
        </LayerCard>

        <LayerCard className="min-w-0">
          <LayerCard.Secondary>
            <h2 className="text-sm font-medium">資金の推移(主の帳簿)</h2>
          </LayerCard.Secondary>
          <LayerCard.Primary className="min-w-0 grow">
            {latest ? (
              <>
                <div className="text-right tabular-nums">
                  <p className="text-2xl font-semibold">{usd(latest.equityEnd, 0)}</p>
                  <p className="text-sm text-kumo-subtle">
                    開始から <span className={pnlColor(change)}>{signedUsd(change)}</span>({main.length} 営業日)
                  </p>
                </div>
                <div className="min-w-0 overflow-hidden">
                  <LineChart
                    ariaLabel="主の帳簿の資金の推移"
                    width={288}
                    height={180}
                    points={main.map((row) => ({ label: isoDay(row.day).slice(5), value: row.equityEnd }))}
                    format={(value) => usd(value, 0)}
                  />
                </div>
              </>
            ) : (
              <p className="text-sm text-kumo-subtle">{EMPTY_DAYS}</p>
            )}
          </LayerCard.Primary>
        </LayerCard>
      </div>

      <div className={selectedDay === null ? "grid grid-cols-1" : CARD_GRID}>
        <LayerCard className="min-w-0">
          <LayerCard.Secondary className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <h2 className="text-sm font-medium">日ごとの成績</h2>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Switch
                size="sm"
                label="停止や異常のあった日だけ"
                checked={onlyProblems}
                onCheckedChange={(checked) => {
                  const query: { day?: number; only?: string } = {};
                  if (selectedDay !== null) {
                    query.day = selectedDay;
                  }
                  if (checked) {
                    query.only = "problems";
                  }
                  void router.visit({ pathname: "/history", query });
                }}
              />
              <LinkButton href="/api/export/trades?book=main" variant="secondary" size="xs">
                全取引を CSV で保存
              </LinkButton>
            </div>
          </LayerCard.Secondary>
          <LayerCard.Primary className="min-w-0 grow">
            {visibleDays.length === 0 ? (
              <p className="text-sm text-kumo-subtle">
                {days.length === 0 ? EMPTY_DAYS : "停止や異常のあった日はありません。"}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <Table className="min-w-max">
                  <Table.Header>
                    <Table.Row>
                      <Table.Head>日付</Table.Head>
                      <Table.Head className={NUMBER_CELL}>損益(主)</Table.Head>
                      <Table.Head className={NUMBER_CELL}>想定との差</Table.Head>
                      <Table.Head className={NUMBER_CELL}>注文</Table.Head>
                      <Table.Head>停止・異常</Table.Head>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {visibleDays.map((day) => {
                      const row = byKey.get(`main:${day}`);
                      const difference = row && row.expectedPnl !== null ? row.pnl - row.expectedPnl : null;
                      const problem = problems[day];
                      const selected = day === selectedDay;
                      return (
                        <Table.Row key={day} variant={selected ? "selected" : "default"}>
                          <Table.Cell className="tabular-nums whitespace-nowrap">
                            <Link
                              href={`/history?day=${day}${onlyProblems ? "&only=problems" : ""}`}
                              aria-current={selected ? "true" : undefined}
                              className="font-medium text-kumo-link underline underline-offset-2"
                            >
                              {isoDay(day)}
                            </Link>
                          </Table.Cell>
                          <Table.Cell className={`${NUMBER_CELL} ${pnlColor(row?.pnl ?? 0)}`}>
                            {row ? signedUsd(row.pnl) : "—"}
                          </Table.Cell>
                          <Table.Cell className={`${NUMBER_CELL} ${pnlColor(difference ?? 0)}`}>
                            {difference === null ? "—" : signedUsd(difference)}
                          </Table.Cell>
                          <Table.Cell className={NUMBER_CELL}>{num(row?.nOrders, 0)}</Table.Cell>
                          <Table.Cell>
                            {problem ? (
                              <Badge variant="error" className="tabular-nums">
                                {problem.label}{problem.count > 1 ? `(${problem.count} 件)` : ""}
                              </Badge>
                            ) : (
                              <span className="text-kumo-subtle">なし</span>
                            )}
                          </Table.Cell>
                        </Table.Row>
                      );
                    })}
                  </Table.Body>
                </Table>
              </div>
            )}
            <p className={NOTE}>「想定との差」は、引けのあとに確定した足で同じ日を再生した損益との差です。</p>
          </LayerCard.Primary>
        </LayerCard>

        {selectedDay !== null && (
          <LayerCard className="min-w-0">
            <LayerCard.Secondary>
              <h2 className="text-sm font-medium tabular-nums">{isoDay(selectedDay)} の記録</h2>
            </LayerCard.Secondary>
            <LayerCard.Primary className="min-w-0 grow">
              {records.length === 0 ? (
                <p className="text-sm text-kumo-subtle">この日の記録はありません。</p>
              ) : (
                <ul className="flex max-h-96 flex-col gap-1.5 overflow-y-auto text-sm wrap-anywhere">
                  {records.map((record) => {
                    const line = describeEvent(record);
                    if (!line) {
                      return null;
                    }
                    return (
                      <li key={record.id} className={line.tone === "bad" ? "text-kumo-danger" : undefined}>
                        <time className="mr-2.5 text-kumo-subtle tabular-nums">{ny(line.ts)}</time>
                        {line.text}
                      </li>
                    );
                  })}
                </ul>
              )}
              <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 border-t border-kumo-line pt-3 text-xs text-kumo-subtle">
                <dt>想定の損益</dt>
                <dd className={`${NUMBER_CELL} ${pnlColor(selectedMain?.expectedPnl ?? 0)}`}>
                  {selectedMain && selectedMain.expectedPnl !== null ? signedUsd(selectedMain.expectedPnl) : "—"}
                </dd>
                <dt>判断の食い違い</dt>
                <dd className={NUMBER_CELL}>{num(selectedMain?.decisionMismatches, 0)}</dd>
                <dt>スリッページ</dt>
                <dd className={NUMBER_CELL}>{selectedMain ? usd(selectedMain.slippageCost) : "—"}</dd>
                <dt>影の帳簿の損益</dt>
                <dd className={`${NUMBER_CELL} ${pnlColor(selectedShadow?.pnl ?? 0)}`}>
                  {selectedShadow ? signedUsd(selectedShadow.pnl) : "—"}
                </dd>
              </dl>
              <p className={NOTE}>時刻は取引所の時刻(ニューヨーク)です。記録は書き足すだけで、書き換えません。</p>
            </LayerCard.Primary>
          </LayerCard>
        )}
      </div>
    </div>
  );
}
