/** Node.js で動かすコマンド用のファイル入出力。Workers では使わない。 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { formatBarsCsv, parseBarsCsv } from "../src/core/bars";
import type { BarSeries } from "../src/core/bars";

export function readBarsFile(path: string): BarSeries {
  const raw = readFileSync(path);
  const text = path.endsWith(".gz") ? gunzipSync(raw).toString("utf8") : raw.toString("utf8");
  return parseBarsCsv(text);
}

export function writeBarsFile(path: string, bars: BarSeries): void {
  mkdirSync(dirname(path), { recursive: true });
  const text = formatBarsCsv(bars);
  writeFileSync(path, path.endsWith(".gz") ? gzipSync(text) : text);
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}
