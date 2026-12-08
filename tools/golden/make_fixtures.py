"""Python 版(otomatty/daytrade-bot)の出力を、TypeScript 版の突き合わせ用に書き出す。

使い方:
    uv run --project <daytrade-bot のパス> python tools/golden/make_fixtures.py tests/fixtures
"""

import gzip
import json
import sys
from dataclasses import asdict
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

from daytrade.backtest import IBKR_FIXED_COST, CostModel, run_backtest
from daytrade.bars import validate_bars
from daytrade.metrics import compute_metrics
from daytrade.strategies.intraday_momentum import (
    IntradayMomentumParams,
    compute_features,
    compute_target,
)
from daytrade.synthetic import make_bars
from daytrade.validation import dataset_hash, run_validation


def _clean(value):
    if isinstance(value, dict):
        return {key: _clean(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_clean(item) for item in value]
    if isinstance(value, (pd.Timestamp,)):
        return value.tz_convert("UTC").isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, (np.integer,)):
        return int(value)
    if isinstance(value, (np.floating, float)):
        return None if not np.isfinite(value) else float(value)
    if isinstance(value, (np.bool_,)):
        return bool(value)
    return value


def _frame(frame: pd.DataFrame) -> list[dict]:
    return [_clean(row) for row in frame.to_dict(orient="records")]


def case(name, bars, variants, out: Path, oos_start: date | None = None):
    path = out / f"{name}.bars.csv.gz"
    text = bars.assign(ts=bars["ts"].dt.strftime("%Y-%m-%dT%H:%M:%SZ")).to_csv(
        index=False, lineterminator="\n", float_format="%.17g"
    )
    with gzip.GzipFile(path, "wb", mtime=0) as handle:
        handle.write(text.encode())
    expected = {
        "n_bars": len(bars),
        "dataset_hash": dataset_hash(bars),
        "bars_report": _clean(
            {
                **{
                    key: value
                    for key, value in asdict(validate_bars(bars)).items()
                    if key != "continuous_days"
                },
                "continuous_days": len(validate_bars(bars).continuous_days),
            }
        ),
        "variants": {},
    }
    for label, params, cost in variants:
        features = compute_features(bars, params)
        target = compute_target(features, params)
        result = run_backtest(features, target, cost)
        decision = (features["minute"] + 1) % params.decision_every_min == 0
        decisions = features.loc[
            decision, ["ts", "sigma", "upper", "lower", "vwap"]
        ].assign(target=target.loc[decision])
        entry = {
            "params": asdict(params),
            "cost": asdict(cost),
            "targets": "".join("+" if t > 0 else "-" if t < 0 else "0" for t in target),
            "target_ts_first": _clean(features["ts"].iloc[0]),
            "decisions": _frame(decisions),
            "daily": _frame(result.daily),
            "trades": _frame(result.trades),
            "metrics": _clean(compute_metrics(result)),
        }
        if oos_start is not None:
            entry["validation"] = _clean(run_validation(bars, params, cost, oos_start))
        expected["variants"][label] = entry
    (out / f"{name}.expected.json").write_text(
        json.dumps(expected, ensure_ascii=False, allow_nan=False), encoding="utf-8"
    )
    print(name, len(bars), path.stat().st_size)


def main(out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    base = IntradayMomentumParams()
    variants = [
        ("default", base, CostModel()),
        ("long_only", IntradayMomentumParams(allow_short=False), CostModel()),
        ("no_vwap", IntradayMomentumParams(use_vwap=False), CostModel()),
        ("ibkr_cost", base, IBKR_FIXED_COST),
        (
            "fast",
            IntradayMomentumParams(
                lookback_days=5, min_lookback_days=3, decision_every_min=15
            ),
            CostModel(),
        ),
    ]
    # 夏時間の終わり(11/3)と短縮取引(11/29, 12/24)をまたぐ期間。
    trend = make_bars(days=60, seed=7, start_date="2024-10-21", trend_days=0.35)
    case("trend60", trend, variants, out, oos_start=date(2024, 12, 2))

    # 欠け・重複・寄り付きの欠けを含むデータ。
    rng = np.random.default_rng(11)
    gappy = make_bars(days=30, seed=3, start_date="2024-06-17", trend_days=0.4)
    drop = rng.choice(len(gappy), size=25, replace=False)
    drop = np.concatenate((drop, [390 * 12]))  # 13日目の寄り付きを落とす
    gappy = gappy.drop(index=drop).reset_index(drop=True)
    gappy = pd.concat([gappy, gappy.iloc[[100, 5000]]], ignore_index=True)
    gappy = gappy.sort_values("ts", kind="stable", ignore_index=True)
    case("gappy30", gappy, variants[:2], out)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
