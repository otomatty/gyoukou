/** 戦略ごとの基準設定と、研究で並べる設定。 */

import { DEFAULT_PARAMS, IntradayMomentum } from "./intraday-momentum";
import type { IntradayMomentumParams } from "./intraday-momentum";
import {
  DEFAULT_PARAMS as ORB_DEFAULT_PARAMS,
  OpeningRangeBreakout,
  openingRangeVariantId,
} from "./opening-range-breakout";
import type { OpeningRangeBreakoutParams } from "./opening-range-breakout";
import type { Strategy } from "./types";

export type StrategyParams = IntradayMomentumParams | OpeningRangeBreakoutParams;

export interface Variant<P extends StrategyParams = IntradayMomentumParams> {
  id: string;
  params: P;
}

export interface GridAxes {
  lookbackDays: Array<number>;
  decisionEveryMin: Array<number>;
  useVwap: Array<boolean>;
  bandMult: Array<number>;
}

/**
 * 既定の格子。論文の値(14日・30分・VWAP あり・幅 1.0)の周りを、結果を見る前に決めた。
 * 「山の頂上が1点だけ高い」のではなく「周りも同じように良い」ことを確かめるために使う。
 */
export const DEFAULT_AXES: GridAxes = {
  lookbackDays: [10, 14, 20],
  decisionEveryMin: [15, 30, 60],
  useVwap: [true, false],
  bandMult: [0.8, 1, 1.2],
};

export function variantId(params: IntradayMomentumParams): string {
  return `lb${params.lookbackDays}-m${params.decisionEveryMin}-${params.useVwap ? "vwap" : "novwap"}-b${params.bandMult}${params.allowShort ? "" : "-long"}`;
}

export function paramGrid(
  base: IntradayMomentumParams,
  axes: GridAxes = DEFAULT_AXES,
): Array<Variant<IntradayMomentumParams>> {
  const variants: Array<Variant<IntradayMomentumParams>> = [];
  for (const lookbackDays of axes.lookbackDays) {
    for (const decisionEveryMin of axes.decisionEveryMin) {
      for (const useVwap of axes.useVwap) {
        for (const bandMult of axes.bandMult) {
          const params: IntradayMomentumParams = {
            ...base,
            lookbackDays,
            // 論文の 14日に対する 10日と同じ割合を、最低の日数にする。
            minLookbackDays: Math.max(1, Math.ceil((lookbackDays * 10) / 14)),
            decisionEveryMin,
            useVwap,
            bandMult,
          };
          variants.push({ id: variantId(params), params });
        }
      }
    }
  }
  return variants;
}

export interface OpeningRangeAxes {
  rangeMinutes: Array<number>;
  targetR: Array<OpeningRangeBreakoutParams["targetR"]>;
  stop: Array<OpeningRangeBreakoutParams["stop"]>;
}

const ORB_AXES: OpeningRangeAxes = {
  rangeMinutes: [5, 15, 30, 60],
  targetR: [5, 10, null],
  stop: ["opposite", "mid"],
};

export interface StrategyFamily<P extends StrategyParams, A> {
  name: string;
  defaultParams: P;
  axes: A;
  create(params: P): Strategy;
  variantId(params: P): string;
  grid(base: P, axes: A): Array<Variant<P>>;
  warmupDays(axes: A): number;
  flipShort(params: P): P;
}

export const MOMENTUM_FAMILY = {
  name: "intraday-momentum" as const,
  defaultParams: DEFAULT_PARAMS,
  axes: DEFAULT_AXES,
  create: (params) => new IntradayMomentum(params),
  variantId,
  grid: (base, axes) => paramGrid(base, axes),
  warmupDays: (axes) => Math.max(...axes.lookbackDays) + 5,
  flipShort: (params) => ({ ...params, allowShort: !params.allowShort }),
} satisfies StrategyFamily<IntradayMomentumParams, GridAxes>;

export const ORB_FAMILY = {
  name: "opening-range-breakout" as const,
  defaultParams: ORB_DEFAULT_PARAMS,
  axes: ORB_AXES,
  create: (params) => new OpeningRangeBreakout(params),
  variantId: openingRangeVariantId,
  grid: (base, axes) => {
    const variants: Array<Variant<OpeningRangeBreakoutParams>> = [];
    for (const rangeMinutes of axes.rangeMinutes) {
      for (const targetR of axes.targetR) {
        for (const stop of axes.stop) {
          const params = { ...base, rangeMinutes, targetR, stop };
          variants.push({ id: openingRangeVariantId(params), params });
        }
      }
    }
    return variants;
  },
  warmupDays: (_axes) => 0,
  flipShort: (params) => ({ ...params, allowShort: !params.allowShort }),
} satisfies StrategyFamily<OpeningRangeBreakoutParams, OpeningRangeAxes>;

export type StrategyName = typeof MOMENTUM_FAMILY.name | typeof ORB_FAMILY.name;

export function createStrategy(
  params: StrategyParams,
  name: StrategyName = MOMENTUM_FAMILY.name,
): Strategy {
  if (name === ORB_FAMILY.name && "rangeMinutes" in params) {
    return ORB_FAMILY.create(params);
  }
  if (name === MOMENTUM_FAMILY.name && "lookbackDays" in params) {
    return MOMENTUM_FAMILY.create(params);
  }
  throw new Error(`戦略 ${name} と設定の種類が一致しません`);
}
