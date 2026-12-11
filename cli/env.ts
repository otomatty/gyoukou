import { readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseEnv } from "node:util";

function findCheckoutEnv(gitFile: string): string | undefined {
  try {
    const gitdirPath = /^gitdir: ([^\r\n\0]+)$/.exec(readFileSync(gitFile, "utf8").trim())?.[1];
    if (!gitdirPath?.trim()) {
      return;
    }
    const gitdir = resolve(dirname(gitFile), gitdirPath);
    if (!statSync(gitdir, { throwIfNoEntry: false })?.isDirectory()) {
      return;
    }

    const commondirFile = join(gitdir, "commondir");
    const worktrees = dirname(gitdir);
    let common: string;
    if (statSync(commondirFile, { throwIfNoEntry: false })) {
      const path = readFileSync(commondirFile, "utf8").trim();
      if (!path || /[\r\n\0]/.test(path)) {
        return;
      }
      common = resolve(gitdir, path);
    } else {
      if (basename(worktrees) !== "worktrees") {
        return;
      }
      common = dirname(worktrees);
    }
    if (!statSync(common, { throwIfNoEntry: false })?.isDirectory()) {
      return;
    }
    const env = join(dirname(common), ".env");
    return statSync(env, { throwIfNoEntry: false })?.isFile() ? env : undefined;
  } catch {
    return;
  }
}

export function findEnvFiles(start: string): Array<string> {
  const paths: Array<string> = [];
  let directory = resolve(start);
  while (true) {
    const path = join(directory, ".env");
    if (statSync(path, { throwIfNoEntry: false })?.isFile()) {
      paths.push(path);
    }
    const gitFile = join(directory, ".git");
    const git = statSync(gitFile, { throwIfNoEntry: false });
    if (git?.isDirectory()) {
      return paths;
    }
    if (git?.isFile()) {
      const checkoutEnv = findCheckoutEnv(gitFile);
      if (checkoutEnv && !paths.includes(checkoutEnv)) {
        paths.push(checkoutEnv);
      }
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
