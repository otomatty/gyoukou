import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { findEnvFiles, loadEnvFiles } from "../cli/env";

describe("CLI の .env 読み込み", () => {
  let temporary: string;
  let checkout: string;
  let worktree: string;
  let nested: string;

  beforeEach(() => {
    temporary = mkdtempSync(join(tmpdir(), "gyoukou-cli-env-"));
    checkout = join(temporary, "checkout");
    worktree = join(checkout, "worktree");
    nested = join(worktree, "nested");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(worktree, ".git"), "gitdir: ../.git/worktrees/test\n");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(temporary, { recursive: true, force: true });
  });

  it("近い順に .env を見つけ、元のチェックアウトで探索を止める", () => {
    const worktreeEnv = join(worktree, ".env");
    const checkoutEnv = join(checkout, ".env");
    mkdirSync(join(checkout, ".git"));
    mkdirSync(join(nested, ".env"));
    writeFileSync(worktreeEnv, "");
    writeFileSync(checkoutEnv, "");
    writeFileSync(join(temporary, ".env"), "");

    expect(findEnvFiles(nested)).toEqual([worktreeEnv, checkoutEnv]);
  });

  it(".git フォルダーがなければ最も近い .env だけを返す", () => {
    const worktreeEnv = join(worktree, ".env");
    writeFileSync(worktreeEnv, "");
    writeFileSync(join(checkout, ".env"), "");

    expect(findEnvFiles(nested)).toEqual([worktreeEnv]);
  });

  it(".env が見つからなければ空の配列を返す", () => {
    mkdirSync(join(checkout, ".git"));

    expect(findEnvFiles(nested)).toEqual([]);
    expect(loadEnvFiles(nested)).toEqual([]);
  });

  it("設定済みの値と近い .env の値を優先し、足りないキーを親から補う", () => {
    const worktreeEnv = join(worktree, ".env");
    const checkoutEnv = join(checkout, ".env");
    mkdirSync(join(checkout, ".git"));
    writeFileSync(worktreeEnv, "GYOUKOU_TEST_SHARED=worktree\nGYOUKOU_TEST_EXISTING=worktree\n");
    writeFileSync(
      checkoutEnv,
      "GYOUKOU_TEST_PARENT=checkout\nGYOUKOU_TEST_SHARED=checkout\nGYOUKOU_TEST_EXISTING=checkout\n",
    );
    vi.stubEnv("GYOUKOU_TEST_PARENT", undefined);
    vi.stubEnv("GYOUKOU_TEST_SHARED", undefined);
    vi.stubEnv("GYOUKOU_TEST_EXISTING", "from-terminal");

    expect(loadEnvFiles(nested)).toEqual([worktreeEnv, checkoutEnv]);
    expect(process.env.GYOUKOU_TEST_PARENT).toBe("checkout");
    expect(process.env.GYOUKOU_TEST_SHARED).toBe("worktree");
    expect(process.env.GYOUKOU_TEST_EXISTING).toBe("from-terminal");
  });
});
