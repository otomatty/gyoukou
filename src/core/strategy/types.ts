import type { Bar } from "../bars";
import type { SessionPosition } from "../time";

/** 判断の根拠として記録する値。 */
export interface StrategyDiagnostics {
  sigma: number | null;
  upper: number | null;
  lower: number | null;
  vwap: number | null;
}

/**
 * 戦略は足を1本ずつ受け取り、目標の向き(+1=買い、0=なし、-1=売り)だけを返す。
 * 株数と発注の可否はエンジンとリスク管理が決める。
 * 過去の足だけで判断すること(先の足を見ない)は、足を1本ずつ渡す形で保証する。
 */
export interface Strategy<Snapshot = unknown> {
  readonly name: string;
  /** 取引時間内の足を時刻順に渡す。position を渡すと時刻の計算を省ける。 */
  onBar(bar: Bar, position?: SessionPosition): number;
  /** この分の足の終値で判断を更新するか。 */
  isDecision(minute: number): boolean;
  diagnostics(): StrategyDiagnostics;
  snapshot(): Snapshot;
  restore(snapshot: Snapshot): void;
}
