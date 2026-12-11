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
    const gitdir = join(checkout, ".git", "worktrees", "test");
    mkdirSync(gitdir, { recursive: true });
    writeFileSync(join(gitdir, "commondir"), "../..\n");
    writeFileSync(join(worktree, ".git"), "gitdir: ../.git/worktrees/test\n");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(temporary, { recursive: true, force: true });
  });

  it("近い順に .env を見つけ、元のチェックアウトで探索を止める", () => {
    const worktreeEnv = join(worktree, ".env");
    const checkoutEnv = join(checkout, ".env");
    mkdirSync(join(nested, ".env"));
    writeFileSync(worktreeEnv, "");
    writeFileSync(checkoutEnv, "");
    writeFileSync(join(temporary, ".env"), "");

    expect(findEnvFiles(nested)).toEqual([worktreeEnv, checkoutEnv]);
  });

  it.each([true, false])("外にある作業ツリーから元の .env を見つける(commondir あり: %s)", (hasCommonDir) => {
    const repo = join(temporary, "repo");
    const wt = join(temporary, "wt");
    const sub = join(wt, "sub");
    const gitdir = join(repo, ".git", "worktrees", "wt");
    mkdirSync(gitdir, { recursive: true });
    if (hasCommonDir) {
      writeFileSync(join(gitdir, "commondir"), "../..\n");
    }
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(wt, ".git"), `gitdir: ${gitdir}\n`);
    writeFileSync(join(wt, ".env"), "");
    writeFileSync(join(repo, ".env"), "");

    expect(findEnvFiles(sub)).toEqual([join(wt, ".env"), join(repo, ".env")]);
  });

  it.each(["gitdir: ../.git/worktrees/missing\n", "壊れた記入\n"])(
    "作業ツリーの gitdir が壊れていれば、そこまでの .env を返す(%j)",
    (gitFile) => {
      const worktreeEnv = join(worktree, ".env");
      writeFileSync(join(worktree, ".git"), gitFile);
      writeFileSync(worktreeEnv, "");
      writeFileSync(join(checkout, ".env"), "");

      expect(findEnvFiles(nested)).toEqual([worktreeEnv]);
    },
  );

  it(".git が見つからなければ最も近い .env だけを返す", () => {
    const outside = join(temporary, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, ".env"), "");
    writeFileSync(join(temporary, ".env"), "");

    expect(findEnvFiles(outside)).toEqual([join(outside, ".env")]);
  });

  it("元のチェックアウトから探すと .git フォルダーで止まる", () => {
    writeFileSync(join(checkout, ".env"), "");
    writeFileSync(join(temporary, ".env"), "");

    expect(findEnvFiles(checkout)).toEqual([join(checkout, ".env")]);
  });

  it(".env が見つからなければ空の配列を返す", () => {

    expect(findEnvFiles(nested)).toEqual([]);
    expect(loadEnvFiles(nested)).toEqual([]);
  });

  it("設定済みの値と近い .env の値を優先し、足りないキーを親から補う", () => {
    const worktreeEnv = join(worktree, ".env");
    const checkoutEnv = join(checkout, ".env");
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
