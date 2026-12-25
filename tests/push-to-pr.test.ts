import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

// Real git, pushing to a local bare repository.
const inputs = new Map<string, string>();
const outputs = new Map<string, string>();
vi.mock("@actions/core", () => ({
  getInput: vi.fn((name: string) => inputs.get(name) ?? ""),
  setOutput: vi.fn((name: string, value: string) => outputs.set(name, value)),
  setSecret: vi.fn(),
  info: vi.fn(),
  notice: vi.fn(),
}));
vi.mock("@actions/github", () => ({ context: { repo: { owner: "o", repo: "r" } } }));

const { main, safePath } = await import("../src/actions/push-to-pr.ts");

const root = process.cwd();
let base: string;
let work: string;
let remote: string;
let from: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const write = (dir: string, path: string, text: string) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
};

beforeEach(() => {
  vi.clearAllMocks();
  inputs.clear();
  outputs.clear();
  base = mkdtempSync(join(tmpdir(), "push-to-pr-"));
  // The action pushes to $GITHUB_SERVER_URL/<owner>/<repo>.git.
  remote = join(base, "server/o/r.git");
  mkdirSync(remote, { recursive: true });
  git(remote, "init", "-q", "--bare");
  process.env.GITHUB_SERVER_URL = `file://${join(base, "server")}`;

  // The PR branch, with a stale lockfile and a folder of old files.
  work = join(base, "work");
  mkdirSync(work);
  git(work, "init", "-q", "-b", "renovate/x");
  write(work, "lock/mise.lock", "old\n");
  write(work, "lock/locks/a.txt", "a\n");
  write(work, "lock/locks/gone.txt", "gone\n");
  write(work, "config.toml", "config\n");
  git(work, "add", ".");
  git(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  git(work, "push", "-q", remote, "HEAD:refs/heads/renovate/x");

  // What the job without write access built.
  from = join(base, "from");
  write(from, "lock/mise.lock", "new\n");
  write(from, "lock/locks/a.txt", "a2\n");
  write(from, "lock/locks/b.txt", "b\n");
  write(from, "config.toml", "the PR's own config, not to commit\n");

  delete process.env.GITHUB_EVENT_PATH;
  process.env.GITHUB_HEAD_REF = "renovate/x";
  inputs.set("token", "secret-token");
  inputs.set("message", "Update mise.lock");
  inputs.set("from", from);
  inputs.set("paths", "lock/mise.lock\nlock/locks");
  process.chdir(work);
});

afterEach(() => {
  process.chdir(root);
  delete process.env.GITHUB_HEAD_REF;
});

const remoteFiles = () => git(remote, "ls-tree", "-r", "--name-only", "renovate/x").split("\n");

describe("safePath", () => {
  it("keeps paths inside the checkout and out of .git", () => {
    expect(safePath("dist/")).toBe("dist");
    expect(safePath("./.changes/unreleased")).toBe(".changes/unreleased");
    for (const bad of ["/etc/passwd", "../x", "a/../../x", ".", "", ".git/config", ".git"]) {
      expect(() => safePath(bad), bad).toThrow();
    }
  });
});

describe("push-to-pr", () => {
  it("replaces the paths with the copies in from, commits as the bot and pushes", async () => {
    await main();

    expect(outputs.get("changed")).toBe("true");
    expect(outputs.get("sha")).toBe(git(remote, "rev-parse", "renovate/x"));
    expect(git(remote, "log", "-1", "--format=%s%n%an <%ae>", "renovate/x")).toBe(
      "Update mise.lock\ngithub-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>",
    );
    expect(git(remote, "show", "renovate/x:lock/mise.lock")).toBe("new");
    expect(git(remote, "show", "renovate/x:lock/locks/a.txt")).toBe("a2");
    // The folder is replaced as a whole: b.txt is new, gone.txt is gone.
    expect(remoteFiles()).toEqual([
      "config.toml",
      "lock/locks/a.txt",
      "lock/locks/b.txt",
      "lock/mise.lock",
    ]);
    // Only the paths: the PR's own config isn't touched.
    expect(git(remote, "show", "renovate/x:config.toml")).toBe("config");
    // The token never lands in the repository's config.
    expect(git(work, "config", "--list", "--local")).not.toContain("extraheader");
  });

  it("deletes a path that's missing from from", async () => {
    inputs.set("paths", "lock/locks");
    execFileSync("rm", ["-rf", join(from, "lock/locks")]);
    await main();
    expect(remoteFiles()).toEqual(["config.toml", "lock/mise.lock"]);
  });

  it("commits the working tree as it is without from", async () => {
    inputs.delete("from");
    inputs.set("paths", "lock/mise.lock");
    write(work, "lock/mise.lock", "edited here\n");
    await main();
    expect(git(remote, "show", "renovate/x:lock/mise.lock")).toBe("edited here");
  });

  it("pushes nothing when nothing changed", async () => {
    const before = git(remote, "rev-parse", "renovate/x");
    inputs.delete("from");
    await main();
    expect(outputs.get("changed")).toBe("false");
    expect(git(remote, "rev-parse", "renovate/x")).toBe(before);
  });

  it("pushes nothing when the branch isn't at expected-sha", async () => {
    const before = git(remote, "rev-parse", "renovate/x");
    inputs.set("expected-sha", "0".repeat(40));
    await main();
    expect(outputs.get("changed")).toBe("false");
    expect(git(remote, "rev-parse", "renovate/x")).toBe(before);
  });

  it("reads expected-sha and the branch from the pull_request event", async () => {
    const event = join(base, "event.json");
    writeFileSync(event, JSON.stringify({ pull_request: { head: { sha: "f".repeat(40) } } }));
    process.env.GITHUB_EVENT_PATH = event;
    await main();
    expect(outputs.get("changed")).toBe("false");

    writeFileSync(
      event,
      JSON.stringify({ pull_request: { head: { sha: git(work, "rev-parse", "HEAD") } } }),
    );
    await main();
    expect(outputs.get("changed")).toBe("true");
  });

  it("runs no git hooks, even with core.hooksPath set in the checkout", async () => {
    const hooks = join(base, "hooks");
    const ran = join(base, "hook-ran");
    mkdirSync(hooks);
    for (const hook of ["pre-commit", "commit-msg", "pre-push"]) {
      writeFileSync(join(hooks, hook), `#!/bin/sh\necho ${hook} >> "${ran}"\nexit 1\n`);
      chmodSync(join(hooks, hook), 0o755);
    }
    git(work, "config", "core.hooksPath", hooks);
    await main();
    expect(outputs.get("changed")).toBe("true");
    expect(existsSync(ran) ? readFileSync(ran, "utf8") : "").toBe("");
  });

  it("needs a branch outside a pull_request event", async () => {
    delete process.env.GITHUB_HEAD_REF;
    await expect(main()).rejects.toThrow("branch is required");
    inputs.set("branch", "renovate/x");
    await main();
    expect(outputs.get("changed")).toBe("true");
  });

  it("refuses a path outside the checkout", async () => {
    inputs.set("paths", "lock/mise.lock\n../escape");
    await expect(main()).rejects.toThrow("inside the repository");
  });
});
