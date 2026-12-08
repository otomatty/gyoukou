/** 判断・発注・約定・停止を、書き足すだけの記録に残す。 */

export type JournalKind =
  | "day_start"
  | "decision"
  | "order"
  | "order_update"
  | "fill"
  | "risk"
  | "incident"
  | "control"
  | "day_end";

export interface JournalRecord {
  kind: JournalKind;
  /** 出来事の時刻(UTC、エポックミリ秒)。 */
  ts: number;
  book: string;
  fields: Record<string, unknown>;
}

export interface Journal {
  write(record: JournalRecord): void;
}

export class MemoryJournal implements Journal {
  readonly records: Array<JournalRecord> = [];
  write(record: JournalRecord): void {
    this.records.push(record);
  }
  /** たまった記録を取り出して空にする。 */
  drain(): Array<JournalRecord> {
    return this.records.splice(0, this.records.length);
  }
}

export const NULL_JOURNAL: Journal = { write() {} };
