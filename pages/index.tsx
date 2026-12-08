import { action, useRouter } from "@void/react";
import { useEffect, useState } from "react";
import { SessionChart } from "../src/ui/SessionChart";
import {
  describeEvent,
  isoDay,
  jst,
  ny,
  reasonLabel,
  signClass,
  signedPct,
  signedUsd,
  usd,
} from "../src/ui/format";
import type { Props } from "./index.server";

type Status = Props["status"];
type ControlAction = "pause" | "resume" | "flatten" | "kill" | "reset";

function headline(status: Status): {
  tone: "idle" | "open" | "warn" | "stop";
  title: string;
  sub: string;
} {
  const main = status.books.find((book) => book.id === "main");
  const holding =
    main && main.position !== 0
      ? `${status.symbol} を ${Math.abs(main.position)} 株、${main.position > 0 ? "買い" : "売り"}で持っています。`
      : "建玉はありません。";
  if (main?.stopped) {
    return {
      tone: "stop",
      title: `停止中です(${reasonLabel(main.stopReason)})`,
      sub: `${holding} 解除するまで、新しい注文は出しません。`,
    };
  }
  if (main?.haltedForDay) {
    return { tone: "warn", title: "今日の新規は止めています(リスクの上限)", sub: holding };
  }
  if (main?.blocked) {
    return { tone: "warn", title: "今日は建てません(データの欠け)", sub: holding };
  }
  if (main?.paused) {
    return {
      tone: "warn",
      title: "新規を止めています",
      sub: `${holding} 再開するまで、新しく建てません。`,
    };
  }
  switch (status.phase) {
    case "open":
      return { tone: "open", title: "取引時間中です", sub: holding };
    case "closing":
      return { tone: "open", title: "引けの決済をしています", sub: holding };
    case "preparing":
      return {
        tone: "idle",
        title: "寄り付きを待っています",
        sub: "過去の足で戦略の準備を済ませました。",
      };
    case "closed":
      return { tone: "idle", title: "今日の取引は終わりました", sub: holding };
    default:
      return { tone: "idle", title: "取引時間外です", sub: status.lastNote };
  }
}

const MODE_LABELS = { demo: "デモ(架空の値動き)", paper: "ペーパー口座", live: "実弾" } as const;

export default function Dashboard({
  status,
  day,
  openMs,
  closeMs,
  bars,
  decisions,
  fills,
  events,
}: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirmKill, setConfirmKill] = useState(false);
  const [flash, setFlash] = useState("");
  const main = status.books.find((book) => book.id === "main");
  const head = headline(status);

  // 取引時間中は、数秒ごとに新しい状態を読み直す。
  useEffect(() => {
    if (status.mode === "demo" || (status.phase !== "open" && status.phase !== "closing")) {
      return;
    }
    const timer = setInterval(() => void router.refresh(), 5000);
    return () => clearInterval(timer);
  }, [router, status.mode, status.phase]);

  const run = async (path: "/?control" | "/?demo", data: Record<string, string>, done: string) => {
    setBusy(true);
    setFlash("");
    try {
      await action(path as never, { data } as never);
      setFlash(done);
    } catch (error) {
      setFlash(`できませんでした: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
      setConfirmKill(false);
    }
  };
  const control = (name: ControlAction, done: string) => run("/?control", { action: name }, done);

  const lossLimit =
    main && status.risk.dailyLossPct !== null ? main.equityStart * status.risk.dailyLossPct : null;
  const lossUsed = main && lossLimit ? Math.min(1, Math.max(0, -main.pnlToday / lossLimit)) : 0;
  const mainFills = fills.filter((fill) => fill.book === "main");

  return (
    <>
      <section className="band" data-tone={head.tone} aria-live="polite">
        <div className="row">
          <span className="mode" data-mode={status.mode}>
            {MODE_LABELS[status.mode]}
          </span>
          {status.modeNote && <span className="note">{status.modeNote}</span>}
        </div>
        <p className="headline">{head.title}</p>
        <p className="sub">
          {head.sub}
          {status.lastBarTs !== null &&
            ` 最後の足は ${ny(status.lastBarTs + 60_000)}(日本時間 ${jst(status.lastBarTs + 60_000)})、$${status.lastBarClose?.toFixed(2)}。`}
        </p>
      </section>

      <div className="grid">
        <div>
          <section className="panel">
            <h2>{day ? `${isoDay(day)} の値動きと建玉` : "値動きと建玉"}</h2>
            <SessionChart
              openMs={openMs}
              closeMs={closeMs}
              nowMs={status.phase === "open" || status.phase === "closing" ? status.now : null}
              bars={bars}
              decisions={decisions}
              fills={mainFills}
              closeLeadMinutes={2}
            />
          </section>

          <section className="panel">
            <h2>帳簿</h2>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>帳簿</th>
                    <th>形</th>
                    <th className="num">建玉</th>
                    <th className="num">今日の損益</th>
                    <th className="num">資金</th>
                    <th className="num">最高値からの下落</th>
                    <th className="num">注文</th>
                    <th>状態</th>
                  </tr>
                </thead>
                <tbody>
                  {status.books.map((book) => (
                    <tr key={book.id}>
                      <td>{book.label}</td>
                      <td>{book.allowShort ? "売りあり" : "買いだけ"}</td>
                      <td className="num">
                        {book.position === 0
                          ? "なし"
                          : `${book.position > 0 ? "買い" : "売り"} ${Math.abs(book.position)}株`}
                      </td>
                      <td className={`num ${signClass(book.pnlToday)}`}>
                        {signedUsd(book.pnlToday)}
                      </td>
                      <td className="num">{usd(book.equity)}</td>
                      <td className="num">{(book.maxDrawdown * 100).toFixed(2)}%</td>
                      <td className="num">{book.nOrders}</td>
                      <td>
                        {book.stopped ? (
                          <span className="tag ng">停止({reasonLabel(book.stopReason)})</span>
                        ) : book.haltedForDay ? (
                          <span className="tag warn">今日は停止</span>
                        ) : book.blocked ? (
                          <span className="tag warn">今日は建てない</span>
                        ) : book.paused ? (
                          <span className="tag warn">新規停止</span>
                        ) : (
                          <span className="tag ok">稼働</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="note">
              影の帳簿は発注せず、同じ足で約定を計算するだけです。主の帳簿と反対の形を並べて記録します。
            </p>
          </section>

          <section className="panel">
            <h2>今日の出来事</h2>
            {events.length === 0 ? (
              <p className="empty">まだ出来事はありません。約定や停止があると、ここに並びます。</p>
            ) : (
              <ul className="events">
                {events.map((event, i) => {
                  const line = describeEvent(event);
                  if (!line) {
                    return null;
                  }
                  return (
                    <li key={i} data-tone={line.tone}>
                      <time>{ny(line.ts)}</time>
                      {line.text}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        <aside className="stack">
          <section className="panel">
            <h2>今日の損益(主の帳簿)</h2>
            <p className={`figure-number ${signClass(main?.pnlToday ?? 0)}`}>
              {signedUsd(main?.pnlToday ?? 0)}
            </p>
            <p className="note">
              {main ? signedPct(main.equityStart ? main.pnlToday / main.equityStart : 0) : "—"}
              (開始時の資金 {usd(main?.equityStart ?? 0, 0)})
            </p>
            {lossLimit !== null && (
              <>
                <div
                  className="meter"
                  data-level={lossUsed > 0.7 ? "high" : "low"}
                  role="meter"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(lossUsed * 100)}
                  aria-label="1日の損失の上限までの使用率"
                  style={{ marginTop: 12 }}
                >
                  <i style={{ width: `${lossUsed * 100}%` }} />
                </div>
                <p className="note">
                  損失の上限 {usd(lossLimit, 0)} のうち {Math.round(lossUsed * 100)}%
                  を使用。達すると決済して今日は止まります。
                </p>
              </>
            )}
          </section>

          <section className="panel">
            <h2>操作</h2>
            <div className="controls">
              {main?.paused ? (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void control("resume", "新規を再開しました")}
                >
                  新規を再開する<small>戦略の判断どおりに建てます</small>
                </button>
              ) : (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void control("pause", "新規を停止しました")}
                >
                  新規を止める<small>持っている建玉は、戦略が手仕舞うまで残します</small>
                </button>
              )}
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void control("flatten", "全決済しました")}
              >
                全決済する<small>成行で決済し、新規も止めます</small>
              </button>
              {confirmKill ? (
                <div className="confirm">
                  <p>緊急停止します。建玉を成行で決済し、解除するまで注文を出しません。</p>
                  <div className="row">
                    <button
                      type="button"
                      className="btn danger solid"
                      disabled={busy}
                      onClick={() => void control("kill", "緊急停止しました")}
                    >
                      緊急停止する
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => setConfirmKill(false)}
                    >
                      やめる
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn danger"
                  disabled={busy || main?.stopped}
                  onClick={() => setConfirmKill(true)}
                >
                  緊急停止<small>確認のあと、すぐ決済して止めます</small>
                </button>
              )}
              {main?.stopped && (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void control("reset", "停止を解除しました")}
                >
                  停止を解除する<small>建玉が無いときだけ解除できます</small>
                </button>
              )}
            </div>
            <p className="flash" role="status">
              {flash}
            </p>
          </section>

          {status.mode === "demo" && (
            <section className="panel">
              <h2>デモの時計</h2>
              <p className="note">
                デモでは時刻が自動では進みません。仮の時刻は ニューヨーク {ny(status.now)} です。
              </p>
              <div className="controls" style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy}
                  onClick={() => void run("/?demo", { step: "30m" }, "30分進めました")}
                >
                  30分進める
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void run("/?demo", { step: "day" }, "1日の終わりまで進めました")}
                >
                  1日の終わりまで進める
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    void run("/?demo", { step: "reset" }, "デモを最初からやり直しました")
                  }
                >
                  デモをやり直す
                </button>
              </div>
            </section>
          )}

          <section className="panel">
            <h2>リスクの上限</h2>
            <dl className="kv">
              <dt>1日の損失</dt>
              <dd>
                {status.risk.dailyLossPct !== null
                  ? `資金の ${(status.risk.dailyLossPct * 100).toFixed(1)}%`
                  : "なし"}
              </dd>
              <dt>最高値からの下落</dt>
              <dd>
                {status.risk.maxDrawdownPct !== null
                  ? `${(status.risk.maxDrawdownPct * 100).toFixed(0)}% で停止`
                  : "なし"}
              </dd>
              <dt>1日の注文数</dt>
              <dd>{status.risk.maxOrdersPerDay ?? "なし"}</dd>
              <dt>発注エラーの連続</dt>
              <dd>{status.risk.maxConsecutiveErrors ?? "なし"} 回で停止</dd>
            </dl>
          </section>
        </aside>
      </div>
    </>
  );
}
