import { Link } from "@void/react";
import { describeEvent, isoDay, ny } from "../src/ui/format";
import type { Props } from "./journal.server";

export default function Journal({ records, only }: Props) {
  return (
    <section className="panel">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h2>記録(新しい順、300件まで)</h2>
        <div className="nav">
          <Link href="/journal" aria-current={only === "all" ? "page" : undefined}>
            すべて
          </Link>
          <Link
            href="/journal?only=problems"
            aria-current={only === "problems" ? "page" : undefined}
          >
            停止と異常だけ
          </Link>
        </div>
      </div>
      {records.length === 0 ? (
        <p className="empty">
          記録はまだありません。発注・約定・停止のたびに、書き足されていきます。
        </p>
      ) : (
        <ul className="events">
          {records.map((record) => {
            const line = describeEvent(record);
            if (!line) {
              return null;
            }
            return (
              <li key={record.id} data-tone={line.tone}>
                <time>
                  {isoDay(record.day)} {ny(record.ts)}
                </time>
                {line.text}
              </li>
            );
          })}
        </ul>
      )}
      <p className="note">
        時刻は取引所の時刻(ニューヨーク)です。記録は書き足すだけで、書き換えません。
      </p>
    </section>
  );
}
