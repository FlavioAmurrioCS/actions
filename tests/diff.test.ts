import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { changedLines, defaultBases, parseDiff, repoRoot } from "../src/lib/diff.ts";

describe("parseDiff", () => {
  it("collects added lines per file, and none for deleted files", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -3,0 +4,2 @@ function a() {",
      "+  one",
      "+  two",
      "@@ -10 +12 @@",
      "-old",
      "+new",
      "@@ -20,3 +23,0 @@",
      "diff --git a/gone.ts b/gone.ts",
      "--- a/gone.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
    ].join("\n");
    const files = parseDiff(diff);
    expect([...files.keys()]).toEqual(["src/a.ts"]);
    expect([...files.get("src/a.ts")!]).toEqual([4, 5, 12]);
  });
});

describe("defaultBases", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("tries the PR's target branch first", () => {
    vi.stubEnv("GITHUB_BASE_REF", "release");
    expect(defaultBases()[0]).toBe("origin/release");
    vi.stubEnv("GITHUB_BASE_REF", "");
    expect(defaultBases()[0]).toBe("origin/HEAD");
  });
});

describe("changedLines", () => {
  const cwd = process.cwd();
  let repo: string;
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();

  beforeEach(() => {
    vi.stubEnv("GITHUB_BASE_REF", "");
    const remote = realpathSync(mkdtempSync(join(tmpdir(), "diff-remote-")));
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    repo = realpathSync(mkdtempSync(join(tmpdir(), "diff-")));
    git("init", "-q", "-b", "main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    git("remote", "add", "origin", remote);
    writeFileSync(join(repo, "a.py"), "one\ntwo\nthree\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    git("push", "-q", "origin", "main");
    git("switch", "-q", "-c", "feature");
    process.chdir(repo);
  });

  afterEach(() => {
    process.chdir(cwd);
    vi.unstubAllEnvs();
  });

  it("compares with the merge-base on origin/main, including uncommitted changes", async () => {
    writeFileSync(join(repo, "a.py"), "one\nTWO\nthree\nfour\n");
    git("commit", "-qam", "change");
    writeFileSync(join(repo, "b.py"), "new\n");
    git("add", "b.py");
    const changes = await changedLines();
    expect(changes?.base).toBe("origin/main");
    expect([...changes!.files.get("a.py")!]).toEqual([2, 4]);
    expect([...changes!.files.get("b.py")!]).toEqual([1]);
    expect(await repoRoot()).toBe(repo);
  });

  it("returns nothing on the base itself, such as a push to main, unless files changed", async () => {
    git("switch", "-q", "main");
    expect(await changedLines()).toBeUndefined();
    writeFileSync(join(repo, "a.py"), "one\ntwo\nthree\nfour\n");
    expect([...(await changedLines())!.files.get("a.py")!]).toEqual([4]);
  });

  it("returns nothing without a base, and fails on a base that doesn't exist", async () => {
    git("remote", "remove", "origin");
    expect(await changedLines()).toBeUndefined();
    await expect(changedLines("origin/nope")).rejects.toThrow(/doesn't resolve/);
  });
});
