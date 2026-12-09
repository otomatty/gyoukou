import { basename } from "node:path";

export function resolveSymbol(values: { symbol?: unknown; bars?: unknown }): {
  symbol: string;
  warning?: string;
} {
  const explicit = typeof values.symbol === "string" ? values.symbol.trim().toUpperCase() : "";
  const filename = typeof values.bars === "string" ? basename(values.bars) : "";
  const inferred = /^[A-Z][A-Z0-9.]{0,9}(?=_)/.exec(filename)?.[0];

  if (explicit && inferred && explicit !== inferred) {
    return {
      symbol: explicit,
      warning: `警告: 足のファイル名の銘柄 ${inferred} と --symbol が食い違うため、--symbol ${JSON.stringify(explicit)} を使います。`,
    };
  }
  const symbol = explicit || inferred;
  if (!symbol) {
    throw new Error("銘柄を決められません。--symbol で指定してください。");
  }
  return { symbol };
}
