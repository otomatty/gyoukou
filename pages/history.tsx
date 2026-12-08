import { LineChart } from "../src/ui/LineChart";
import { bookLabel, isoDay, ny, num, signClass, signedUsd, usd } from "../src/ui/format";
import type { Props } from "./history.server";

export default function History({ daily, trades, stage }: Props) {
  const main = daily.filter((row) => row.book === "main");
  const total = main.reduce((sum, row) => sum + row.pnl, 0);
  const days = [...new Set(daily.map((row) => row.day))].sort((a, b) => b - a);
  const byKey = new Map(daily.map((row) => [`${row.book}:${row.day}`, row]));
  return (
    <>
      <section className="band" data-tone={stage.passed ? "open" : "idle"}>
        <p className="headline">
          {stage.passed
            ? "仮想売買の段階に合格しています"
            : "仮想売買の段階は、まだ合格していません"}
        </p>
        <p className="sub">
          主の帳簿の累計 {signedUsd(total)}、{main.length}{" "}
          営業日。少額の実弾へ進めるのは、下の条件をすべて満たしてからです。
        </p>
      </section>

      <section className="panel">
        <h2>次の段階へ進む条件({stage.version})</h2>
        <table>
          <thead>
            <tr>
              <th>条件</th>
              <th className="num">いまの値</th>
              <th className="num">基準</th>
              <th>判定</th>
            </tr>
          </thead>
          <tbody>
            {stage.checks.map((check) => (
              <tr key={check.id}>
                <td>{check.label}</td>
                <td className="num">
                  {check.value === null
                    ? "まだ測れません"
                    : num(check.value, check.id === "days" || check.id === "incidents" ? 0 : 4)}
                </td>
                <td className="num">
                  {check.id === "days"
                    ? "60 以上"
                    : check.id === "incidents"
                      ? "0 件"
                      : check.id === "tracking"
                        ? "−2 以上"
                        : `${check.threshold} 以下`}
                </td>
                <td>
                  {check.passed ? (
                    <span className="tag ok">満たす</span>
                  ) : (
                    <span className="tag">まだ</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="panel">
        <h2>資金の推移(主の帳簿)</h2>
        <LineChart
          ariaLabel="主の帳簿の資金の推移"
          points={main.map((row) => ({ label: isoDay(row.day).slice(5), value: row.equityEnd }))}
          format={(value) => usd(value, 0)}
        />
      </section>

      <section className="panel">
        <h2>日ごとの成績</h2>
        {days.length === 0 ? (
          <p className="empty">
            まだ1日も終わっていません。引けのあとに、その日の成績がここに並びます。
          </p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>日付</th>
                  <th className="num">主の損益</th>
                  <th className="num">想定の損益</th>
                  <th className="num">注文</th>
                  <th className="num">スリッページ</th>
                  <th className="num">判断の食い違い</th>
                  <th className="num">影の損益</th>
                </tr>
              </thead>
              <tbody>
                {days.slice(0, 120).map((day) => {
                  const m = byKey.get(`main:${day}`);
                  const s = byKey.get(`shadow:${day}`);
                  return (
                    <tr key={day}>
                      <td>{isoDay(day)}</td>
                      <td className={`num ${signClass(m?.pnl ?? 0)}`}>
                        {m ? signedUsd(m.pnl) : "—"}
                      </td>
                      <td className="num">
                        {m?.expectedPnl === null || m?.expectedPnl === undefined
                          ? "—"
                          : signedUsd(m.expectedPnl)}
                      </td>
                      <td className="num">{m?.nOrders ?? "—"}</td>
                      <td className="num">{m ? usd(m.slippageCost) : "—"}</td>
                      <td className="num">{m?.decisionMismatches ?? "—"}</td>
                      <td className={`num ${signClass(s?.pnl ?? 0)}`}>
                        {s ? signedUsd(s.pnl) : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="note">
          「想定の損益」は、引けのあとに確定した足で同じ日を再生した値です。実際との差が、検証と本番のずれになります。
        </p>
      </section>

      <section className="panel">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2>最近の取引</h2>
          <a href="/api/export/trades?book=main">主の帳簿の全取引を CSV で保存</a>
        </div>
        {trades.length === 0 ? (
          <p className="empty">まだ取引はありません。</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>日付</th>
                  <th>帳簿</th>
                  <th>向き</th>
                  <th className="num">株数</th>
                  <th>建てた時刻</th>
                  <th>決済の時刻</th>
                  <th className="num">建値</th>
                  <th className="num">決済値</th>
                  <th className="num">損益</th>
                </tr>
              </thead>
              <tbody>
                {trades.map((trade) => (
                  <tr key={trade.id}>
                    <td>{isoDay(trade.day)}</td>
                    <td>{bookLabel(trade.book)}</td>
                    <td>{trade.side > 0 ? "買い" : "売り"}</td>
                    <td className="num">{trade.qty}</td>
                    <td>{ny(trade.entryTs)}</td>
                    <td>{ny(trade.exitTs)}</td>
                    <td className="num">{trade.entryPrice.toFixed(2)}</td>
                    <td className="num">{trade.exitPrice.toFixed(2)}</td>
                    <td className={`num ${signClass(trade.pnl)}`}>{signedUsd(trade.pnl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
