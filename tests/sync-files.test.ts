import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { readFragments } from "../src/lib/fragment.ts";

// Real git, fetching from a local bare repository.
const inputs = new Map<string, string>();
const outputs = new Map<string, string>();
vi.mock("@actions/core", () => ({
  getInput: vi.fn((name: string) => inputs.get(name) ?? ""),
  setOutput: vi.fn((name: string, value: string) => outputs.set(name, value)),
  setSecret: vi.fn(),
  info: vi.fn(),
  notice: vi.fn(),
}));

const { main } = await import("../src/actions/sync-files.ts");
const { prBody, prTitle } = await import("../src/actions/sticky-pr.ts");

const root = process.cwd();
let base: string;
let work: string;
let from: string;
let temp: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();
const write = (dir: string, path: string, content: string | Buffer) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), content);
};
const read = (path: string) => readFileSync(join(work, path), "utf8");
const executable = (path: string) => (statSync(join(work, path)).mode & 0o100) !== 0;
const fragments = () => readFragments(join(temp, "pr-changes"));
const status = () => git(work, "status", "--porcelain", "--untracked-files=all");

beforeEach(() => {
  vi.clearAllMocks();
  inputs.clear();
  outputs.clear();
  base = mkdtempSync(join(tmpdir(), "sync-files-test-"));
  temp = join(base, "temp");
  mkdirSync(temp);
  vi.stubEnv("RUNNER_TEMP", temp);
  vi.stubEnv("GITHUB_SERVER_URL", `file://${join(base, "server")}`);

  work = join(base, "work");
  write(work, "a.txt", "old\n");
  write(work, "same.txt", "same\n");
  write(work, "folder/keep.txt", "keep\n");
  git(work, "init", "-q");
  git(work, "add", ".");
  git(work, "commit", "-qm", "init");

  from = join(base, "from");
  write(from, "a.txt", "new\n");
  write(from, "same.txt", "same\n");
  write(from, "sub/b.txt", "b\n");
  inputs.set("from", from);
  process.chdir(work);
});

afterEach(() => {
  process.chdir(root);
  vi.unstubAllEnvs();
});

describe("copying", () => {
  it("copies, renames and creates folders, and lists only what changed", async () => {
    inputs.set("files", "a.txt\n\n  same.txt\nsub/b.txt => new/folder/c.txt\n");
    await main();
    expect(read("a.txt")).toBe("new\n");
    expect(read("new/folder/c.txt")).toBe("b\n");
    expect(outputs.get("changed")).toBe("true");
    expect(outputs.get("files")).toBe("a.txt\nnew/folder/c.txt");
    expect(outputs.has("sha")).toBe(false);
  });

  it("copies nothing and writes no fragment when every file is the same", async () => {
    inputs.set("files", "same.txt");
    await main();
    expect(outputs.get("changed")).toBe("false");
    expect(status()).toBe("");
    expect(await fragments()).toEqual([]);
  });

  it("copies binary content as it is", async () => {
    const bytes = Buffer.from([0, 255, 13, 10, 128, 10]);
    write(from, "image", bytes);
    inputs.set("files", "image");
    await main();
    expect(readFileSync(join(work, "image")).equals(bytes)).toBe(true);
  });

  it("copies the executable bit, and counts it as a change", async () => {
    write(from, "run.sh", "#!/bin/sh\n");
    chmodSync(join(from, "run.sh"), 0o755);
    chmodSync(join(from, "same.txt"), 0o755);
    inputs.set("files", "run.sh\nsame.txt");
    await main();
    expect(executable("run.sh")).toBe(true);
    expect(executable("same.txt")).toBe(true);
    expect(outputs.get("files")).toBe("run.sh\nsame.txt");

    chmodSync(join(from, "same.txt"), 0o644);
    await main();
    expect(executable("same.txt")).toBe(false);
    expect(outputs.get("files")).toBe("same.txt");
  });

  it("reads every file before it writes one", async () => {
    // Copying within one folder: b gets the old a, and c gets the old b.
    write(work, "b.txt", "b\n");
    inputs.set("from", ".");
    inputs.set("files", "a.txt => b.txt\nb.txt => c.txt");
    await main();
    expect(read("b.txt")).toBe("old\n");
    expect(read("c.txt")).toBe("b\n");
  });
});

describe("repository", () => {
  let first: string;
  let second: string;
  let source: string;

  beforeEach(() => {
    source = join(base, "server/o/r.git");
    write(source, "a.txt", "v1\n");
    git(source, "init", "-q", "-b", "trunk");
    git(source, "add", ".");
    git(source, "commit", "-qm", "one");
    first = git(source, "rev-parse", "HEAD");
    git(source, "tag", "-a", "v1", "-m", "v1");
    git(source, "branch", "old");
    write(source, "a.txt", "v2\n");
    git(source, "commit", "-qam", "two");
    second = git(source, "rev-parse", "HEAD");

    inputs.delete("from");
    inputs.set("repository", "o/r");
    inputs.set("token", "secret-token");
    inputs.set("files", "a.txt");
  });

  it("copies from the default branch and cleans up", async () => {
    await main();
    expect(read("a.txt")).toBe("v2\n");
    expect(outputs.get("sha")).toBe(second);
    expect(readdirSync(temp)).toEqual(["pr-changes"]);
    expect(git(work, "config", "--list", "--local")).not.toContain("extraheader");
  });

  it("copies from a branch, an annotated tag or a commit", async () => {
    for (const ref of ["old", "v1", first]) {
      write(work, "a.txt", "old\n");
      inputs.set("ref", ref);
      await main();
      expect(read("a.txt"), ref).toBe("v1\n");
      // The commit, also for an annotated tag.
      expect(outputs.get("sha"), ref).toBe(first);
    }
  });

  it("sets sha when nothing changed", async () => {
    write(work, "a.txt", "v2\n");
    await main();
    expect(outputs.get("changed")).toBe("false");
    expect(outputs.get("sha")).toBe(second);
  });

  it("works without a token", async () => {
    inputs.delete("token");
    await main();
    expect(outputs.get("changed")).toBe("true");
  });

  it("fails on an unknown ref or a missing file, and cleans up", async () => {
    inputs.set("ref", "nope");
    await expect(main()).rejects.toThrow("nope");
    inputs.delete("ref");
    inputs.set("files", "a.txt\nmissing.txt");
    await expect(main()).rejects.toThrow("missing.txt doesn't exist in the source");
    expect(status()).toBe("");
    expect(readdirSync(temp)).toEqual([]);
  });

  it("refuses a symlink committed to the repository", async () => {
    symlinkSync("/etc/hosts", join(source, "link"));
    git(source, "add", ".");
    git(source, "commit", "-qm", "link");
    inputs.set("files", "link => a.txt");
    await expect(main()).rejects.toThrow("link is a symlink");
    expect(status()).toBe("");
  });

  it("runs no git hooks from the runner's config", async () => {
    const ran = join(base, "hook-ran");
    write(base, "hooks/post-checkout", `#!/bin/sh\ntouch "${ran}"\n`);
    chmodSync(join(base, "hooks/post-checkout"), 0o755);
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "core.hooksPath");
    vi.stubEnv("GIT_CONFIG_VALUE_0", join(base, "hooks"));
    await main();
    expect(outputs.get("changed")).toBe("true");
    expect(existsSync(ran)).toBe(false);
  });
});

describe("unsafe or wrong files", () => {
  /** Runs with a good line first, which must not be copied either. */
  async function refuses(line: string, message: string) {
    const before = status();
    inputs.set("files", `a.txt\n${line}`);
    await expect(main(), line).rejects.toThrow(message);
    expect(read("a.txt"), line).toBe("old\n");
    expect(status(), line).toBe(before);
    expect(outputs.get("changed"), line).toBe("false");
    expect(await fragments(), line).toEqual([]);
  }

  it("refuses paths outside the source or the checkout", async () => {
    write(base, "outside.txt", "outside\n");
    await refuses("../outside.txt => x", "inside the source");
    await refuses(`${base}/outside.txt => x`, "inside the source");
    await refuses("a.txt => ../outside.txt", "inside the checkout");
    await refuses("a.txt => x/../../outside.txt", "inside the checkout");
    await refuses(`a.txt => ${base}/outside.txt`, "inside the checkout");
    expect(readFileSync(join(base, "outside.txt"), "utf8")).toBe("outside\n");
  });

  it("refuses .git on both sides", async () => {
    const config = read(".git/config");
    write(from, ".git/config", "x");
    for (const path of [".git/config", ".GIT/config", "sub/.git/config"]) {
      await refuses(`${path} => x`, "can't be in .git");
      await refuses(`a.txt => ${path}`, "can't be in .git");
    }
    expect(read(".git/config")).toBe(config);
  });

  it("refuses symlinks in the source", async () => {
    write(base, "outside/secret.txt", "secret\n");
    symlinkSync(join(base, "outside/secret.txt"), join(from, "link.txt"));
    symlinkSync(join(base, "outside"), join(from, "linked"));
    symlinkSync("nowhere", join(from, "broken"));
    await refuses("link.txt => x", "link.txt is a symlink");
    await refuses("linked/secret.txt => x", "linked is a symlink");
    await refuses("broken => x", "broken is a symlink");
  });

  it("refuses symlinks in the checkout", async () => {
    write(base, "outside/target.txt", "target\n");
    symlinkSync(join(base, "outside/target.txt"), join(work, "link.txt"));
    symlinkSync(join(base, "outside"), join(work, "linked"));
    symlinkSync(join(base, "outside/created.txt"), join(work, "broken"));
    await refuses("sub/b.txt => link.txt", "link.txt is a symlink");
    await refuses("sub/b.txt => linked/target.txt", "linked is a symlink");
    await refuses("sub/b.txt => linked/deep/new.txt", "linked is a symlink");
    await refuses("sub/b.txt => broken", "broken is a symlink");
    expect(readFileSync(join(base, "outside/target.txt"), "utf8")).toBe("target\n");
    expect(readdirSync(join(base, "outside"))).toEqual(["target.txt"]);
  });

  it("refuses missing files and folders", async () => {
    await refuses("missing.txt", "missing.txt doesn't exist in the source");
    await refuses("sub => x", "sub isn't a file in the source");
    await refuses("sub/b.txt => folder", "folder isn't a file");
    await refuses("sub/b.txt => same.txt/b.txt", "same.txt isn't a folder");
    await refuses("sub/b.txt => folder/", "the destination must be a file");
  });

  it("refuses destinations that conflict", async () => {
    await refuses("sub/b.txt => ./a.txt", "a.txt is listed twice");
    await refuses("same.txt => x\nsub/b.txt => x/y", "x/y and x can't both be files");
    await refuses("same.txt => x/y\nsub/b.txt => x", "x and x/y can't both be files");
  });

  it("refuses malformed lines, and reports every problem at once", async () => {
    await refuses("=> x", "expected");
    await refuses("a.txt =>", "expected");
    await refuses("a => b => c", "expected");
    inputs.set("files", "missing.txt\n../x");
    await expect(main()).rejects.toThrow(/missing\.txt: .*\n\.\.\/x: /);
  });
});

describe("inputs", () => {
  beforeEach(() => inputs.set("files", "a.txt"));

  it("needs either repository or from", async () => {
    inputs.set("repository", "o/r");
    await expect(main()).rejects.toThrow("not both");
    inputs.clear();
    inputs.set("files", "a.txt");
    await expect(main()).rejects.toThrow("not neither");
  });

  it("checks repository, from and files", async () => {
    inputs.set("from", join(base, "missing"));
    await expect(main()).rejects.toThrow("existing folder");
    inputs.set("from", from);
    inputs.set("files", " \n");
    await expect(main()).rejects.toThrow("no files");
    inputs.delete("from");
    for (const bad of ["r", "o/r/x", "../r", "https://github.com/o/r", "-o /r"]) {
      inputs.set("repository", bad);
      await expect(main(), bad).rejects.toThrow("owner/name");
    }
  });
});

describe("change fragment", () => {
  it("links the commit, and gives sticky-pr its title and description", async () => {
    const source = join(base, "server/o/r.git");
    write(source, "conf/a.toml", "v1\n");
    write(source, "same.txt", "changed\n");
    git(source, "init", "-q");
    git(source, "add", ".");
    git(source, "commit", "-qm", "one");
    const sha = git(source, "rev-parse", "HEAD");
    inputs.delete("from");
    inputs.set("repository", "o/r");
    inputs.set("files", "conf/a.toml => a.toml\nsame.txt");
    await main();

    const all = await fragments();
    expect(prTitle("", all)).toBe("Sync files from o/r");
    const body = prBody("sticky-pr", all);
    const url = `${process.env.GITHUB_SERVER_URL}/o/r/commit/${sha}`;
    expect(body).toContain(`Copied 2 files from [o/r@${sha.slice(0, 7)}](${url})`);
    expect(body).toContain("2 changed files");
    expect(body).toContain("`a.toml` — new, from `conf/a.toml`");
    expect(body).toMatch(/`same\.txt`$/m);
  });

  it("names the source", async () => {
    inputs.set("files", "a.txt");
    const summary = async (source: string) => {
      write(work, "a.txt", "old\n");
      inputs.set("source", source);
      await main();
      return (await fragments())[0]!.summary;
    };
    expect(await summary("")).toBe("Copied 1 file");
    expect(await summary("https://example.com/x")).toBe("Copied 1 file from https://example.com/x");
    expect(await summary("ghcr.io/o/image:1.2.3")).toBe(
      "Copied 1 file from `ghcr.io/o/image:1.2.3`",
    );
  });

  it("keeps the sections of two steps apart, in a custom folder", async () => {
    const dir = join(base, "custom");
    inputs.set("fragment-dir", dir);
    inputs.set("files", "a.txt");
    await main();
    inputs.set("files", "sub/b.txt => b.txt");
    await main();
    expect((await readFragments(dir)).map((f) => f.items?.[0]?.name)).toEqual(["a.txt", "b.txt"]);
  });
});
