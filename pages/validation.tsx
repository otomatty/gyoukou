import type { Metrics } from "../src/core/metrics";
import { LineChart } from "../src/ui/LineChart";
import { jstFull, num, pct, signedPct, signedUsd } from "../src/ui/format";
import type { Props } from "./validation.server";

const VERDICTS = {
  robust: { tone: "open", title: "検証に合格し、追加の点検もすべて通りました" },
  fragile: { tone: "warn", title: "検証には合格しましたが、追加の点検に通らない項目があります" },
  rejected: { tone: "stop", title: "検証(gate-v2)に合格していません" },
} as const;

function MetricsRow({ label, m }: { label: string; m: Metrics }) {
  return (
    <tr>
      <td>{label}</td>
      <td className="num">{signedPct(m.cagr)}</td>
      <td className="num">{num(m.sharpe)}</td>
      <td className="num">{num(m.tStat)}</td>
      <td className="num">{pct(m.maxDrawdown)}</td>
      <td className="num">{m.nTrades.toLocaleString()}</td>
      <td className="num">{m.nDays.toLocaleString()}</td>
    </tr>
  );
}

const ruleSign = { min: "以上", max: "以下", gt: "より大きい" } as const;

export default function Validation({ research, power }: Props) {
  return (
    <>
      {research ? (
        <Research data={research} />
      ) : (
        <section className="band">
          <p className="headline">実データでの検証の報告は、まだありません</p>
          <p className="sub">
            1分足を取得して <code>pnpm cli research</code> を実行し、<code>pnpm cli publish</code>{" "}
            で送ると、ここに結果が出ます。手順は README にあります。
          </p>
        </section>
      )}

      {power.map((p) => (
        <section className="panel" key={p.scenario ?? "basic"}>
          <h2>
            検証の道具そのものの点検(架空のデータ、
            {p.scenario === "realistic" ? "実データと同じ長さ" : "短い期間"})
          </h2>
          <p className="note">
            種を変えた架空の値動き {p.seeds} 本ずつ(全 {p.days} 日、うち検証期間 {p.oosDays}{" "}
            日)で、研究を丸ごと走らせた結果です。
            優位性のない筋書きでの合格は「偶然の合格」、仕込んだ筋書きでの合格は「見つけられた」ことを表します。
          </p>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>筋書き</th>
                  <th className="num">シャープの平均</th>
                  <th className="num">シャープ 0.8 以上</th>
                  <th className="num">gate-v2 に合格</th>
                  <th className="num">追加の点検も合格</th>
                </tr>
              </thead>
              <tbody>
                {p.rows.map((row) => (
                  <tr key={row.label}>
                    <td>{row.label}</td>
                    <td className="num">{num(row.meanSharpe)}</td>
                    <td className="num">{pct(row.naivePassRate, 0)}</td>
                    <td className="num">{pct(row.gatePassRate, 0)}</td>
                    <td className="num">{pct(row.robustPassRate, 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </>
  );
}

function Research({ data }: { data: NonNullable<Props["research"]> }) {
  const { report } = data;
  const verdict = VERDICTS[report.scorecard.verdict];
  const s = report.significance;
  const axes = report.config.axes;
  const cell = (lookback: number, band: number, minutes: number, vwap: boolean) =>
    report.robustness.grid.find(
      (row) =>
        row.params.lookbackDays === lookback &&
        row.params.bandMult === band &&
        row.params.decisionEveryMin === minutes &&
        row.params.useVwap === vwap,
    );
  const maxAbs = Math.max(0.1, ...report.robustness.grid.map((row) => Math.abs(row.oosSharpe)));
  return (
    <>
      <section className="band" data-tone={verdict.tone}>
        <p className="headline">{verdict.title}</p>
        <p className="sub">
          {report.symbol}、{report.dataset.startDate}〜{report.dataset.endDate}(
          {report.dataset.nDays.toLocaleString()} 日、{report.dataset.nBars.toLocaleString()} 本)。
          検証期間は {report.config.oosStart} から。追加の点検は {report.scorecard.total} 項目中{" "}
          {report.scorecard.passed} 項目に合格。 報告の受信 {jstFull(data.createdAt)}(日本時間)。
        </p>
      </section>

      <div className="cols">
        <section className="panel">
          <h2>追加の点検({report.scorecard.version})</h2>
          <table>
            <thead>
              <tr>
                <th>項目</th>
                <th className="num">値</th>
                <th className="num">基準</th>
                <th>判定</th>
              </tr>
            </thead>
            <tbody>
              {report.scorecard.checks.map((check) => (
                <tr key={check.id}>
                  <td>
                    {check.label}
                    {check.group === "risk" ? "(リスクの目安。判定には使いません)" : ""}
                  </td>
                  <td className="num">{num(check.value, 3)}</td>
                  <td className="num">
                    {check.threshold} {ruleSign[check.rule]}
                  </td>
                  <td>
                    {check.passed ? (
                      <span className="tag ok">合格</span>
                    ) : (
                      <span className="tag ng">不合格</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="note">
            項目と基準は、実データの結果を見る前に決めました。gate-v2 は変えていません。
          </p>
        </section>

        <section className="panel">
          <h2>偶然で出た成績ではないか</h2>
          <dl className="kv">
            <dt>シャープ(90% の区間)</dt>
            <dd>
              {num(s.bootstrap.sharpe.point)}({num(s.bootstrap.sharpe.lo)} 〜{" "}
              {num(s.bootstrap.sharpe.hi)})
            </dd>
            <dt>年率の収益(90% の区間)</dt>
            <dd>
              {pct(s.bootstrap.annReturn.point)}({pct(s.bootstrap.annReturn.lo)} 〜{" "}
              {pct(s.bootstrap.annReturn.hi)})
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
        </section>
      </div>

      <section className="panel">
        <h2>成績(コスト込み)</h2>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>期間</th>
                <th className="num">年率</th>
                <th className="num">シャープ</th>
                <th className="num">t値</th>
                <th className="num">最大下落</th>
                <th className="num">取引数</th>
                <th className="num">日数</th>
              </tr>
            </thead>
            <tbody>
              <MetricsRow label="戦略を決める期間" m={report.base.inSample} />
              <MetricsRow label="検証期間" m={report.base.outOfSample} />
              <MetricsRow label="検証期間(コスト2倍)" m={report.base.outOfSampleCostScaled} />
              {report.alternatives.map((alt) => (
                <MetricsRow key={alt.id} label={`検証期間・${alt.label}`} m={alt.oos} />
              ))}
            </tbody>
          </table>
        </div>
        <p className="note">
          gate-v2:{" "}
          {report.base.gate.passed ? "合格" : `不合格(${report.base.gate.failed.join("、")})`}。
          下の3行は結果を見る前に決めた別の形で、選ぶためではなく並べて記録するためのものです。
        </p>
      </section>

      <section className="panel">
        <h2>検証期間の資金の推移(開始を 1 とする)</h2>
        <LineChart
          ariaLabel="検証期間の資金の推移"
          points={report.equityCurve.map((point) => ({
            label: point.date.slice(0, 7),
            value: point.equity,
          }))}
          format={(value) => value.toFixed(2)}
        />
      </section>

      <section className="panel">
        <h2>設定を少し変えても成り立つか(検証期間のシャープ)</h2>
        <div className="scroll">
          <table className="heat">
            <thead>
              <tr>
                <th>過去の日数 / 幅の倍率</th>
                {axes.decisionEveryMin.flatMap((minutes) =>
                  axes.useVwap.map((vwap) => (
                    <th className="num" key={`${minutes}-${vwap}`}>
                      {minutes}分・VWAP{vwap ? "あり" : "なし"}
                    </th>
                  )),
                )}
              </tr>
            </thead>
            <tbody>
              {axes.lookbackDays.flatMap((lookback) =>
                axes.bandMult.map((band) => (
                  <tr key={`${lookback}-${band}`}>
                    <td>
                      {lookback}日 / {band}
                    </td>
                    {axes.decisionEveryMin.flatMap((minutes) =>
                      axes.useVwap.map((vwap) => {
                        const row = cell(lookback, band, minutes, vwap);
                        const value = row?.oosSharpe ?? Number.NaN;
                        const isBase =
                          lookback === report.config.params.lookbackDays &&
                          band === report.config.params.bandMult &&
                          minutes === report.config.params.decisionEveryMin &&
                          vwap === report.config.params.useVwap;
                        return (
                          <td
                            key={`${minutes}-${vwap}`}
                            data-sign={value > 0 ? "pos" : "neg"}
                            style={{
                              ["--w" as string]: Math.round((Math.abs(value) / maxAbs) * 45),
                              fontWeight: isBase ? 700 : 400,
                              outline: isBase ? "2px solid var(--ink)" : undefined,
                              outlineOffset: -2,
                            }}
                          >
                            {value > 0 ? "+" : value < 0 ? "−" : ""}
                            {num(Math.abs(value))}
                          </td>
                        );
                      }),
                    )}
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
        <p className="note">
          枠で囲んだのが論文の設定です。{report.robustness.grid.length} 通りのうち{" "}
          {pct(report.robustness.fractionPositive, 0)} がプラス、中央値は{" "}
          {num(report.robustness.medianOosSharpe)}。
          過去の窓で一番良い設定を選び直し続けた場合(ウォークフォワード)のシャープは{" "}
          {num(report.robustness.walkForward.sharpe)}、t値は{" "}
          {num(report.robustness.walkForward.tStat)}。
        </p>
      </section>

      <div className="cols">
        <section className="panel">
          <h2>年ごと(検証期間)</h2>
          <table>
            <thead>
              <tr>
                <th>年</th>
                <th className="num">収益率</th>
                <th className="num">シャープ</th>
              </tr>
            </thead>
            <tbody>
              {report.breakdown.years.map((year) => (
                <tr key={year.year}>
                  <td>{year.year}</td>
                  <td className={`num ${year.totalReturn >= 0 ? "pos" : "neg"}`}>
                    {signedPct(year.totalReturn)}
                  </td>
                  <td className="num">{num(year.sharpe)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="panel">
          <h2>利益の偏りと、買い・売り</h2>
          <dl className="kv">
            <dt>対数収益の合計</dt>
            <dd>{num(report.breakdown.concentration.totalLogReturn, 3)}</dd>
            <dt>最も良い 10日を除く</dt>
            <dd>{num(report.breakdown.concentration.withoutTop10, 3)}</dd>
            <dt>最も良い 20日を除く</dt>
            <dd>{num(report.breakdown.concentration.withoutTop20, 3)}</dd>
            <dt>利益の半分を稼いだ日数</dt>
            <dd>{report.breakdown.concentration.daysForHalfOfGain} 日</dd>
            {report.breakdown.sides.map((side) => (
              <span key={side.side} style={{ display: "contents" }}>
                <dt>
                  {side.side === "long" ? "買い" : "売り"}({side.trades.toLocaleString()} 回、勝率{" "}
                  {pct(side.winRate, 1)})
                </dt>
                <dd>{signedUsd(side.pnl)}</dd>
              </span>
            ))}
          </dl>
        </section>
        <section className="panel">
          <h2>コストの前提を変えると</h2>
          <table>
            <thead>
              <tr>
                <th>前提</th>
                <th className="num">年率</th>
                <th className="num">シャープ</th>
              </tr>
            </thead>
            <tbody>
              {report.costs.map((row) => (
                <tr key={row.label}>
                  <td>{row.label}</td>
                  <td className={`num ${row.oos.cagr >= 0 ? "pos" : "neg"}`}>
                    {signedPct(row.oos.cagr)}
                  </td>
                  <td className="num">{num(row.oos.sharpe)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
      <p className="note" style={{ marginTop: 12 }}>
        データの指紋(SHA-256): {report.dataset.hash}
      </p>
    </>
  );
}
