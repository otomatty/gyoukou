import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseEnv } from "node:util";

export function findEnvFiles(start: string): Array<string> {
  const paths: Array<string> = [];
  let directory = resolve(start);
  while (true) {
    const path = join(directory, ".env");
    if (statSync(path, { throwIfNoEntry: false })?.isFile()) {
      paths.push(path);
    }
    if (statSync(join(directory, ".git"), { throwIfNoEntry: false })?.isDirectory()) {
      return paths;
    }
    const parent = dirname(directory);
    if (parent === directory) {
      return paths.slice(0, 1);
    }
    directory = parent;
  }
}

export function loadEnvFiles(start = process.cwd()): Array<string> {
  const paths = findEnvFiles(start);
  for (const path of paths) {
    for (const [key, value] of Object.entries(parseEnv(readFileSync(path, "utf8")))) {
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  }
  return paths;
}
