/**
 * 日中モメンタム(ノイズ領域のブレイク)。
 *
 * 出典: Zarattini, Aziz, Barbon "Beat the Market: An Effective Intraday Momentum
 * Strategy for S&P500 ETF (SPY)" (Swiss Finance Institute Research Paper No. 24-97)。
 *
 * 各分について、過去 lookbackDays 日の「寄り付きからの値動きの絶対値」の平均 sigma を取り、
 *   上限 = max(当日の始値, 前日の終値) × (1 + sigma)
 *   下限 = min(当日の始値, 前日の終値) × (1 − sigma)
 * を「ノイズ領域」とする。decisionEveryMin 分ごとに、終値が上限と VWAP の両方を上回れば買い、
 * 下限と VWAP の両方を下回れば売り、どちらでもなければ建玉なしにする。引けの足では必ず 0 にする。
 *
 * Python 版(otomatty/daytrade-bot の live/strategy.py)と同じ計算順で書き、
 * 出力が一致することをテストで確かめている。
 */

import type { Bar } from "../bars";
import { SESSION_MINUTES, lastMinute, sessionPosition } from "../time";
import type { SessionPosition } from "../time";
import type { Strategy, StrategyDiagnostics } from "./types";

export interface IntradayMomentumParams {
  /** sigma の平均を取る日数。 */
  lookbackDays: number;
  /** sigma を有効とみなす最低の日数。 */
  minLookbackDays: number;
  /** 何分ごとに判断するか。 */
  decisionEveryMin: number;
  /** VWAP の条件を使うか。 */
  useVwap: boolean;
  /** 売り(空売り)を許すか。 */
  allowShort: boolean;
  /** ノイズ領域の幅の倍率。論文は 1。大きくするとブレイクの条件が厳しくなる。 */
  bandMult: number;
}

/** 論文の値。 */
export const DEFAULT_PARAMS: IntradayMomentumParams = {
  lookbackDays: 14,
  minLookbackDays: 10,
  decisionEveryMin: 30,
  useVwap: true,
  allowShort: true,
  bandMult: 1,
};

export function validateParams(params: IntradayMomentumParams): void {
  const { lookbackDays, minLookbackDays, decisionEveryMin, bandMult } = params;
  if (!(bandMult > 0) || !Number.isFinite(bandMult)) {
    throw new Error("bandMult は正の数を指定してください");
  }
  if (!Number.isInteger(lookbackDays) || lookbackDays < 1) {
    throw new Error("lookbackDays は1以上の整数を指定してください");
  }
  if (!Number.isInteger(minLookbackDays) || minLookbackDays < 1 || minLookbackDays > lookbackDays) {
    throw new Error("minLookbackDays は1以上、lookbackDays 以下の整数を指定してください");
  }
  if (!Number.isInteger(decisionEveryMin) || decisionEveryMin < 1) {
    throw new Error("decisionEveryMin は1以上の整数を指定してください");
  }
}

export interface IntradayMomentumSnapshot {
  day: number | null;
  close: number | null;
  prevClose: number | null;
  dayOpen: number | null;
  /** 当日の分ごとの値動き。欠けは null。 */
  moves: Array<number | null>;
  /** 過去の日の値動き(古い順)。 */
  history: Array<Array<number | null>>;
  /**
   * 当日の分ごとの sigma。history を省いた小さい保存(compact)のときに入れる。
   * この形で戻すと当日の判断は続けられるが、翌日は履歴を入れ直すまで建てない。
   */
  sigmaProfile?: Array<number | null>;
  /** 次の日の準備(prime)を済ませたか。 */
  primed?: boolean;
  volume: number;
  value: number;
  volumeError: number;
  valueError: number;
  decision: number;
  target: number;
}

function emptyMoves(): Float64Array {
  return new Float64Array(SESSION_MINUTES).fill(Number.NaN);
}

function toNullable(values: Float64Array): Array<number | null> {
  return Array.from(values, (v) => (Number.isNaN(v) ? null : v));
}

function fromNullable(values: ReadonlyArray<number | null>): Float64Array {
  const out = emptyMoves();
  for (let i = 0; i < Math.min(values.length, SESSION_MINUTES); i++) {
    const v = values[i];
    if (v !== null && v !== undefined) {
      out[i] = v;
    }
  }
  return out;
}

export class IntradayMomentum implements Strategy<IntradayMomentumSnapshot> {
  readonly name = "intraday_momentum";
  readonly params: IntradayMomentumParams;

  private history: Array<Float64Array> = [];
  private sigmaByMinute: Float64Array = emptyMoves();
  private day: number | null = null;
  private close: number | null = null;
  private prevClose: number | null = null;
  private dayOpen: number | null = null;
  private moves: Float64Array = emptyMoves();
  // pandas の groupby().cumsum() と同じ補償加算(Kahan)で積む。
  private volume = 0;
  private value = 0;
  private volumeError = 0;
  private valueError = 0;
  private decision = 0;
  private target = 0;
  private primed = false;

  sigma: number | null = null;
  upper: number | null = null;
  lower: number | null = null;
  vwap: number | null = null;

  constructor(params: IntradayMomentumParams = DEFAULT_PARAMS) {
    validateParams(params);
    this.params = { ...params };
  }

  isDecision(minute: number): boolean {
    return (minute + 1) % this.params.decisionEveryMin === 0;
  }

  diagnostics(): StrategyDiagnostics {
    return { sigma: this.sigma, upper: this.upper, lower: this.lower, vwap: this.vwap };
  }

  onBar(bar: Bar, position?: SessionPosition): number {
    const session = position ?? sessionPosition(bar.ts);
    if (!session) {
      return this.target;
    }
    const { day, minute } = session;

    if (day !== this.day) {
      if (!this.primed) {
        this.rollHistory();
      }
      this.primed = false;
      this.day = day;
      this.prevClose = this.close;
      this.dayOpen = minute === 0 && !Number.isNaN(bar.open) ? bar.open : null;
      this.moves = emptyMoves();
      this.volume = this.value = 0;
      this.volumeError = this.valueError = 0;
      this.decision = 0;
    }

    this.close = Number.isNaN(bar.close) ? null : bar.close;
    if (this.dayOpen) {
      const move = Math.abs(bar.close / this.dayOpen - 1);
      if (Number.isFinite(move) && Number.isNaN(this.moves[minute]!)) {
        this.moves[minute] = move;
      }
    }

    const sigma = this.sigmaByMinute[minute]!;
    this.sigma = Number.isNaN(sigma) ? null : sigma;

    const typical = (bar.high + bar.low + bar.close) / 3;
    const value = typical * bar.volume;
    if (!Number.isNaN(bar.volume)) {
      const adjusted = bar.volume - this.volumeError;
      const updated = this.volume + adjusted;
      this.volumeError = updated - this.volume - adjusted;
      this.volume = updated;
    }
    this.vwap = null;
    if (!Number.isNaN(value)) {
      const adjusted = value - this.valueError;
      const updated = this.value + adjusted;
      this.valueError = updated - this.value - adjusted;
      this.value = updated;
      if (this.volume) {
        this.vwap = this.value / this.volume;
      }
    }

    const valid = this.sigma !== null && this.prevClose !== null;
    this.upper = this.lower = null;
    if (valid && this.dayOpen !== null) {
      const width = this.params.bandMult * this.sigma!;
      this.upper = Math.max(this.dayOpen, this.prevClose!) * (1 + width);
      this.lower = Math.min(this.dayOpen, this.prevClose!) * (1 - width);
    }
    if (this.isDecision(minute)) {
      this.decision = this.signal(bar.close);
    }

    this.target = valid && minute !== lastMinute(day) ? this.decision : 0;
    return this.target;
  }

  /** 終えた日を履歴に入れ、次の日に使う sigma を計算する。 */
  private rollHistory(): void {
    if (this.day !== null) {
      this.history.push(this.moves);
      if (this.history.length > this.params.lookbackDays) {
        this.history.shift();
      }
    }
    this.sigmaByMinute = this.computeSigmaProfile();
  }

  /**
   * 次の日の準備を先に済ませる。これを呼んでから compact で保存すると、
   * 履歴を持たなくても次の日の sigma を使える。
   */
  prime(): void {
    if (this.primed) {
      return;
    }
    this.rollHistory();
    this.primed = true;
  }

  /** 次の日に使う sigma を、分ごとにまとめて計算する。次の日の足には依存しない。 */
  private computeSigmaProfile(): Float64Array {
    const profile = emptyMoves();
    const { minLookbackDays } = this.params;
    if (this.history.length < minLookbackDays) {
      return profile;
    }
    for (let minute = 0; minute < SESSION_MINUTES; minute++) {
      // Neumaier の補償加算。Python 版の fsum に合わせて丸め誤差を抑える。
      let sum = 0;
      let compensation = 0;
      let count = 0;
      for (const past of this.history) {
        const move = past[minute]!;
        if (Number.isNaN(move)) {
          continue;
        }
        const next = sum + move;
        compensation += Math.abs(sum) >= Math.abs(move) ? sum - next + move : move - next + sum;
        sum = next;
        count++;
      }
      if (count >= minLookbackDays) {
        profile[minute] = (sum + compensation) / count;
      }
    }
    return profile;
  }

  private signal(close: number): number {
    if (this.upper === null || this.lower === null) {
      return 0;
    }
    const { useVwap, allowShort } = this.params;
    if (useVwap && this.vwap === null) {
      return 0;
    }
    if (close > this.upper && (!useVwap || close > this.vwap!)) {
      return 1;
    }
    if (allowShort && close < this.lower && (!useVwap || close < this.vwap!)) {
      return -1;
    }
    return 0;
  }

  /** これまでに終えた日数(sigma の材料になる日数)。 */
  get historyDays(): number {
    return this.history.length;
  }

  snapshot(options: { compact?: boolean } = {}): IntradayMomentumSnapshot {
    const snapshot: IntradayMomentumSnapshot = {
      primed: this.primed,
      day: this.day,
      close: this.close,
      prevClose: this.prevClose,
      dayOpen: this.dayOpen,
      moves: toNullable(this.moves),
      history: options.compact ? [] : this.history.map(toNullable),
      volume: this.volume,
      value: this.value,
      volumeError: this.volumeError,
      valueError: this.valueError,
      decision: this.decision,
      target: this.target,
    };
    if (options.compact) {
      snapshot.sigmaProfile = toNullable(this.sigmaByMinute);
    }
    return snapshot;
  }

  restore(snapshot: IntradayMomentumSnapshot): void {
    this.day = snapshot.day;
    this.close = snapshot.close;
    this.prevClose = snapshot.prevClose;
    this.dayOpen = snapshot.dayOpen;
    this.moves = fromNullable(snapshot.moves);
    this.history = snapshot.history.map(fromNullable);
    this.volume = snapshot.volume;
    this.value = snapshot.value;
    this.volumeError = snapshot.volumeError;
    this.valueError = snapshot.valueError;
    this.decision = snapshot.decision;
    this.target = snapshot.target;
    this.primed = snapshot.primed ?? false;
    if (snapshot.sigmaProfile) {
      this.sigmaByMinute = fromNullable(snapshot.sigmaProfile);
    } else {
      this.sigmaByMinute = this.day === null ? emptyMoves() : this.computeSigmaProfile();
    }
    this.sigma = this.upper = this.lower = this.vwap = null;
  }
}
