import { describe, expect, it } from "vite-plus/test";
import { resolveSymbol } from "../cli/symbol";

describe("足を読むコマンドの銘柄", () => {
  it("ファイル名から銘柄を決められなくても --symbol を使う", () => {
    expect(resolveSymbol({ symbol: "QQQ", bars: "bars.csv" })).toEqual({ symbol: "QQQ" });
  });

  it("--symbol を大文字にそろえてからファイル名の銘柄と比べる", () => {
    expect(resolveSymbol({ symbol: "qqq", bars: "QQQ_1min.csv.gz" })).toEqual({ symbol: "QQQ" });
  });

  it("ディレクトリを除いたファイル名から銘柄を決める", () => {
    expect(resolveSymbol({ bars: "SPY_archive/data/QQQ_1min.csv.gz" })).toEqual({ symbol: "QQQ" });
    expect(resolveSymbol({ bars: "SPY_1min.csv" })).toEqual({ symbol: "SPY" });
  });

  it("銘柄の途中にピリオドや数字を使える", () => {
    expect(resolveSymbol({ bars: "data/BRK.B_1min.csv.gz" })).toEqual({ symbol: "BRK.B" });
    expect(resolveSymbol({ bars: "A123456789_1min.csv" })).toEqual({ symbol: "A123456789" });
  });

  it.each(["QQQ_archive/bars.csv", "qqq_1min.csv", "1ABC_1min.csv", "A1234567890_1min.csv"])(
    "ファイル名 %s から銘柄を決められなければエラーにする",
    (bars) => {
      expect(() => resolveSymbol({ bars })).toThrow(
        "銘柄を決められません。--symbol で指定してください",
      );
    },
  );

  it("銘柄が食い違うときは --symbol と警告を返す", () => {
    const result = resolveSymbol({ symbol: "spy", bars: "data/QQQ_1min.csv.gz" });
    expect(result).toEqual({
      symbol: "SPY",
      warning:
        '警告: 足のファイル名の銘柄 QQQ と --symbol が食い違うため、--symbol "SPY" を使います。',
    });
  });
});
