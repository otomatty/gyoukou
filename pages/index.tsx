import { Banner } from "@cloudflare/kumo/components/banner";
import { Button } from "@cloudflare/kumo/components/button";
import { LayerCard } from "@cloudflare/kumo/components/layer-card";
import { Meter } from "@cloudflare/kumo/components/meter";
import { Link, action, useRouter } from "@void/react";
import { useEffect, useState } from "react";
import { SessionChart } from "../src/ui/SessionChart";
import {
  describeEvent,
  isoDay,
  jst,
  ny,
  pct,
  reasonLabel,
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

// 状態の調子(tone)を、Kumo の Banner の見た目に対応づける。
const BANNER_VARIANTS = {
  open: "default",
  idle: "secondary",
  warn: "alert",
  stop: "error",
} as const;

const pnlColor = (value: number) =>
  value > 0 ? "text-kumo-success" : value < 0 ? "text-kumo-danger" : "";

const HISTORY_LINK = "text-sm font-medium text-kumo-link underline underline-offset-2";

export default function Dashboard({
  status,
  stage,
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

  const { risk } = status;
  const lossLimit = main && risk.dailyLossPct !== null ? main.equityStart * risk.dailyLossPct : 0;
  const loss = Math.max(0, -(main?.pnlToday ?? 0));
  const lossUsed = lossLimit > 0 ? Math.min(1, loss / lossLimit) : 0;
  const stageDays = stage.checks.find((check) => check.id === "days");
  const incidents = stage.checks.find((check) => check.id === "incidents");
  const shadow = status.books.find((book) => book.id === "shadow");
  const pnl = main?.pnlToday ?? 0;
  const mainFills = fills.filter((fill) => fill.book === "main");

  return (
    <div className="flex flex-col gap-4 text-kumo-default tabular-nums">
      <Banner
        aria-live="polite"
        variant={BANNER_VARIANTS[head.tone]}
        className="[&>div>div:first-child>p]:text-[16px] [&>div>div:first-child>p]:font-bold max-sm:[&>div]:flex-col max-sm:[&>div]:items-stretch max-sm:[&>div>div:last-child>button]:w-full"
        title={head.title}
        description={
          <span className="wrap-anywhere">
            {head.sub}
            {status.lastBarTs !== null &&
              ` 最後の足は ${ny(status.lastBarTs + 60_000)}(日本時間 ${jst(status.lastBarTs + 60_000)})、$${status.lastBarClose?.toFixed(2)}。`}
            {status.modeNote && <span className="mt-1 block">{status.modeNote}</span>}
          </span>
        }
        action={
          main?.stopped ? (
            <Button
              type="button"
              variant="primary"
              size="lg"
              disabled={busy}
              onClick={() => void control("reset", "停止を解除しました")}
            >
              停止を解除する
            </Button>
          ) : (
            <Button
              type="button"
              variant="destructive"
              size="lg"
              disabled={busy || confirmKill}
              onClick={() => setConfirmKill(true)}
            >
              緊急停止
            </Button>
          )
        }
      />

      {confirmKill && !main?.stopped && (
        <div
          className="flex flex-col gap-3 rounded-lg border border-kumo-danger bg-kumo-danger-tint p-4 text-sm text-kumo-danger"
          role="group"
          aria-labelledby="confirm-kill-message"
        >
          <p id="confirm-kill-message">
            緊急停止します。建玉を成行で決済し、解除するまで注文を出しません。
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="destructive"
              size="lg"
              disabled={busy}
              onClick={() => void control("kill", "緊急停止しました")}
            >
              緊急停止する
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              disabled={busy}
              onClick={() => setConfirmKill(false)}
            >
              やめる
            </Button>
          </div>
        </div>
      )}

      <p className="text-sm wrap-anywhere text-kumo-subtle empty:absolute" role="status">
        {flash}
      </p>

      <div className="m-0 grid grid-cols-1 items-stretch gap-4 md:grid-cols-3">
        <LayerCard className="min-w-0">
          <LayerCard.Secondary>
            <h2 className="text-sm font-medium">今日の損益</h2>
          </LayerCard.Secondary>
          <LayerCard.Primary className="grow">
            <p className={pnlColor(pnl)}>
              <strong className="text-2xl">{signedUsd(pnl)}</strong>{" "}
              <span className="text-sm">
                {main ? signedPct(main.equityStart ? pnl / main.equityStart : 0) : "—"}
              </span>
            </p>
            <p className="text-sm text-kumo-subtle">
              資金 {main ? `${usd(main.equity, 0)}(開始時 ${usd(main.equityStart, 0)})` : "—"}
            </p>
          </LayerCard.Primary>
        </LayerCard>

        <LayerCard className="min-w-0">
          <LayerCard.Secondary>
            <h2 className="text-sm font-medium">損失の上限まで</h2>
          </LayerCard.Secondary>
          <LayerCard.Primary className="grow">
            {risk.dailyLossPct === null ? (
              <p className="text-2xl font-bold">上限なし</p>
            ) : (
              <>
                <p className="text-2xl font-bold">
                  残り {main ? usd(Math.max(0, lossLimit - loss)) : "—"}
                </p>
                {main && (
                  <Meter
                    label="上限までの使用率"
                    value={Math.round(lossUsed * 100)}
                    indicatorClassName={
                      lossUsed > 0.7 ? "from-kumo-danger via-kumo-danger to-kumo-danger" : undefined
                    }
                  />
                )}
                <p className="text-sm text-kumo-subtle">
                  上限は資金の {pct(risk.dailyLossPct, 1)}。達すると決済して今日は止まります。
                </p>
              </>
            )}
          </LayerCard.Primary>
        </LayerCard>

        <LayerCard className="min-w-0">
          <LayerCard.Secondary>
            <h2 className="text-sm font-medium">次の段階まで</h2>
          </LayerCard.Secondary>
          <LayerCard.Primary className="grow">
            <p className="text-2xl font-bold">
              {stageDays?.value ?? "—"} / {stageDays?.threshold ?? "—"}{" "}
              <span className="text-sm font-medium">営業日</span>
            </p>
            {stageDays && stageDays.value !== null && (
              <Meter
                label="営業日の進み具合"
                showValue={false}
                value={Math.min(stageDays.value, stageDays.threshold)}
                max={stageDays.threshold}
              />
            )}
            <p className="text-sm text-kumo-subtle">
              仮想売買の段階。事故 {incidents?.value ?? "—"} 件。
            </p>
            <Link href="/history" className={HISTORY_LINK}>
              条件を見る
            </Link>
          </LayerCard.Primary>
        </LayerCard>
      </div>

      <LayerCard className="min-w-0">
        <LayerCard.Secondary>
          <h2 className="text-sm font-medium">
            {day ? `${isoDay(day)} の値動きと建玉` : "値動きと建玉"}
          </h2>
        </LayerCard.Secondary>
        <LayerCard.Primary>
          {day === null ? (
            <p className="text-sm text-kumo-subtle">
              まだ値動きの記録がありません。取引時間になると、ここに図が出ます。
            </p>
          ) : (
            <SessionChart
              openMs={openMs}
              closeMs={closeMs}
              nowMs={status.phase === "open" || status.phase === "closing" ? status.now : null}
              bars={bars}
              decisions={decisions}
              fills={mainFills}
              closeLeadMinutes={2}
            />
          )}
        </LayerCard.Primary>
      </LayerCard>

      <div className="m-0 grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <LayerCard className="min-w-0">
          <LayerCard.Secondary>
            <h2 className="text-sm font-medium">今日の出来事</h2>
          </LayerCard.Secondary>
          <LayerCard.Primary>
            {events.length === 0 ? (
              <p className="py-4 text-sm text-kumo-subtle">
                まだ出来事はありません。約定や停止があると、ここに並びます。
              </p>
            ) : (
              <ul className="flex flex-col gap-1.5 text-sm wrap-anywhere">
                {events.map((event, i) => {
                  const line = describeEvent(event);
                  if (!line) {
                    return null;
                  }
                  return (
                    <li key={i} className={line.tone === "bad" ? "text-kumo-danger" : undefined}>
                      <time className="mr-2.5 text-kumo-subtle">{ny(line.ts)}</time>
                      {line.text}
                    </li>
                  );
                })}
              </ul>
            )}
            <Link href="/history" className={HISTORY_LINK}>
              過去の日の記録は「ふり返り」で見る
            </Link>
          </LayerCard.Primary>
        </LayerCard>

        <aside className="flex min-w-0 flex-col gap-4">
          <LayerCard>
            <LayerCard.Secondary>
              <h2 className="text-sm font-medium">ほかの操作</h2>
            </LayerCard.Secondary>
            <LayerCard.Primary>
              <Button
                type="button"
                variant="secondary"
                size="lg"
                className="w-full"
                disabled={busy}
                aria-describedby="new-orders-note"
                onClick={() =>
                  void (main?.paused
                    ? control("resume", "新規を再開しました")
                    : control("pause", "新規を停止しました"))
                }
              >
                {main?.paused ? "新規を再開する" : "新規を止める"}
              </Button>
              <p id="new-orders-note" className="text-xs text-kumo-subtle">
                {main?.paused
                  ? "戦略の判断どおりに建てます"
                  : "持っている建玉は、戦略が手仕舞うまで残します"}
              </p>
              <Button
                type="button"
                variant="secondary"
                size="lg"
                className="w-full"
                disabled={busy}
                aria-describedby="flatten-note"
                onClick={() => void control("flatten", "全決済しました")}
              >
                全決済する
              </Button>
              <p id="flatten-note" className="text-xs text-kumo-subtle">
                成行で決済し、新規も止めます
              </p>
              <div className="space-y-1 border-t border-kumo-line pt-2 text-xs text-kumo-subtle">
                {shadow && (
                  <p>
                    影の帳簿({shadow.allowShort ? "売りあり" : "買いだけ"})の今日の損益{" "}
                    <span className={pnlColor(shadow.pnlToday)}>{signedUsd(shadow.pnlToday)}</span>
                  </p>
                )}
                <p>
                  リスクの上限: 1日の損失{" "}
                  {risk.dailyLossPct === null ? "なし" : pct(risk.dailyLossPct, 1)}、最高値からの下落{" "}
                  {risk.maxDrawdownPct === null ? "なし" : pct(risk.maxDrawdownPct, 0)}(いま{" "}
                  {main ? pct(main.maxDrawdown) : "—"})、注文{" "}
                  {risk.maxOrdersPerDay === null ? "上限なし" : `${risk.maxOrdersPerDay} 件`}(いま{" "}
                  {main?.nOrders ?? "—"} 件)、発注エラーの連続{" "}
                  {risk.maxConsecutiveErrors === null ? "上限なし" : `${risk.maxConsecutiveErrors} 回`}
                </p>
              </div>
            </LayerCard.Primary>
          </LayerCard>

          {status.mode === "demo" && (
            <LayerCard>
              <LayerCard.Secondary>
                <h2 className="text-sm font-medium">デモの時計</h2>
              </LayerCard.Secondary>
              <LayerCard.Primary>
                <p className="text-sm text-kumo-subtle">
                  デモでは時刻が自動では進みません。仮の時刻は ニューヨーク {ny(status.now)} です。
                </p>
                <Button
                  type="button"
                  variant="primary"
                  size="lg"
                  disabled={busy}
                  onClick={() => void run("/?demo", { step: "30m" }, "30分進めました")}
                >
                  30分進める
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="lg"
                  disabled={busy}
                  onClick={() => void run("/?demo", { step: "day" }, "1日の終わりまで進めました")}
                >
                  1日の終わりまで進める
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="lg"
                  disabled={busy}
                  onClick={() =>
                    void run("/?demo", { step: "reset" }, "デモを最初からやり直しました")
                  }
                >
                  デモをやり直す
                </Button>
              </LayerCard.Primary>
            </LayerCard>
          )}
        </aside>
      </div>
    </div>
  );
}
