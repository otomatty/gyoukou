/** 手数料とスリッページの前提。 */
export interface CostModel {
  /** 1株あたりの手数料(USD)。 */
  commissionPerShare: number;
  /** 1株あたりのスリッページ(USD)。約定を不利な向きにずらす。 */
  slippagePerShare: number;
  /** 1注文あたりの最低手数料(USD)。 */
  minCommissionPerOrder: number;
  /** 約定代金に対する手数料の割合(0.00132 = 0.132%)。 */
  commissionPctNotional: number;
}

/** 論文の前提。1株 $0.0035 の手数料と $0.001 のスリッページ。 */
export const PAPER_COST: CostModel = {
  commissionPerShare: 0.0035,
  slippagePerShare: 0.001,
  minCommissionPerOrder: 0,
  commissionPctNotional: 0,
};

/** Interactive Brokers の固定料金に、気配の幅の半分のスリッページを足した前提。 */
export const IBKR_FIXED_COST: CostModel = {
  commissionPerShare: 0.005,
  slippagePerShare: 0.005,
  minCommissionPerOrder: 1,
  commissionPctNotional: 0,
};

/** Alpaca は株式の売買手数料が無料。スリッページは気配の幅の半分を置く。 */
export const ALPACA_COST: CostModel = {
  commissionPerShare: 0,
  slippagePerShare: 0.005,
  minCommissionPerOrder: 0,
  commissionPctNotional: 0,
};

export const ZERO_COST: CostModel = {
  commissionPerShare: 0,
  slippagePerShare: 0,
  minCommissionPerOrder: 0,
  commissionPctNotional: 0,
};

export function scaleCost(cost: CostModel, multiplier: number): CostModel {
  return {
    commissionPerShare: cost.commissionPerShare * multiplier,
    slippagePerShare: cost.slippagePerShare * multiplier,
    minCommissionPerOrder: cost.minCommissionPerOrder * multiplier,
    commissionPctNotional: cost.commissionPctNotional * multiplier,
  };
}

/** 1注文の手数料。price はスリッページを入れる前の価格。 */
export function commissionFor(cost: CostModel, shares: number, price: number): number {
  const variable = shares * cost.commissionPerShare + shares * price * cost.commissionPctNotional;
  return Math.max(cost.minCommissionPerOrder, variable);
}
