import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { writeFragment, type Fragment } from "../src/lib/fragment.ts";

// Real git, pushing to a local bare repository; the GitHub API is mocked.
const inputs = new Map<string, string>();
const outputs = new Map<string, string>();
vi.mock("@actions/core", () => ({
  getInput: vi.fn((name: string) => inputs.get(name) ?? ""),
  setOutput: vi.fn((name: string, value: string) => outputs.set(name, value)),
  setSecret: vi.fn(),
  info: vi.fn(),
  notice: vi.fn(),
}));

const pulls = {
  list: vi.fn(async (): Promise<{ data: { number: number }[] }> => ({ data: [] })),
  create: vi.fn(async (_p: { title: string; body: string; head: string; base: string }) => ({
    data: { number: 1, html_url: "https://x/pull/1" },
  })),
  update: vi.fn(async (_p: { pull_number: number; title: string; body: string }) => ({
    data: { number: 7, html_url: "https://x/pull/7" },
  })),
};
vi.mock("@actions/github", () => ({
  context: { repo: { owner: "o", repo: "r" }, payload: { repository: { default_branch: "main" } } },
  getOctokit: vi.fn(() => ({ rest: { pulls } })),
}));

const { main, prBody, prTitle } = await import("../src/actions/sticky-pr.ts");

const root = process.cwd();
let work: string;
let remote: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const fragment = (overrides: Partial<Fragment> = {}): Fragment => ({
  version: 1,
  id: "changie",
  title: "Release v1.0.0",
  status: "neutral",
  details: "### Added\n\n- A thing.",
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  inputs.clear();
  outputs.clear();
  const base = mkdtempSync(join(tmpdir(), "sticky-pr-"));
  // The action pushes to $GITHUB_SERVER_URL/<owner>/<repo>.git.
  remote = join(base, "server/o/r.git");
  mkdirSync(remote, { recursive: true });
  git(remote, "init", "-q", "--bare");
  process.env.GITHUB_SERVER_URL = `file://${join(base, "server")}`;

  work = join(base, "work");
  mkdirSync(work);
  git(work, "init", "-q", "-b", "main");
  writeFileSync(join(work, "a.txt"), "a\n");
  git(work, "add", "a.txt");
  git(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");

  inputs.set("branch", "chore/release");
  inputs.set("token", "secret-token");
  inputs.set("fragment-dir", join(base, "fragments"));
  process.chdir(work);
});

afterEach(() => {
  process.chdir(root);
});

describe("prTitle and prBody", () => {
  it("prefers the input, then the only fragment's title", () => {
    expect(prTitle("chore: x", [fragment()])).toBe("chore: x");
    expect(prTitle("", [fragment()])).toBe("Release v1.0.0");
    expect(prTitle("", [fragment(), fragment({ id: "b" })])).toBe("Automated changes");
  });

  it("renders fragments as sections above the footer", () => {
    const body = prBody("sticky-pr", [fragment()]);
    expect(body).toContain("### :information_source: Release v1.0.0");
    expect(body).toContain("- A thing.");
    expect(body).toMatch(/updated automatically/);
  });
});

describe("main", () => {
  it("does nothing without changes", async () => {
    await main();
    expect(outputs.get("changed")).toBe("false");
    expect(pulls.create).not.toHaveBeenCalled();
  });

  it("commits only add-paths, pushes the branch and opens the PR", async () => {
    await writeFragment(inputs.get("fragment-dir")!, fragment());
    writeFileSync(join(work, "CHANGELOG.md"), "# log\n");
    writeFileSync(join(work, "stray.txt"), "not this\n");
    inputs.set("add-paths", "CHANGELOG.md");
    inputs.set("title", "chore(release): v1.0.0");
    await main();

    expect(git(remote, "log", "-1", "--format=%s%n%an", "chore/release")).toBe(
      "chore(release): v1.0.0\ngithub-actions[bot]",
    );
    expect(git(remote, "show", "--name-only", "--format=", "chore/release")).toBe("CHANGELOG.md");
    expect(pulls.create).toHaveBeenCalledWith(
      expect.objectContaining({
        head: "chore/release",
        base: "main",
        title: "chore(release): v1.0.0",
      }),
    );
    expect(pulls.create.mock.calls[0]![0].body).toContain("Release v1.0.0");
    expect(outputs.get("pr-url")).toBe("https://x/pull/1");
    // The token never lands in the repository's config.
    expect(git(work, "config", "--list", "--local")).not.toContain("extraheader");
  });

  it("force-pushes over the previous run and updates the open PR", async () => {
    writeFileSync(join(work, "CHANGELOG.md"), "# one\n");
    await main();
    git(work, "switch", "-q", "main");
    writeFileSync(join(work, "CHANGELOG.md"), "# two\n");
    pulls.list.mockResolvedValueOnce({ data: [{ number: 7 }] });
    await main();

    expect(git(remote, "show", "chore/release:CHANGELOG.md")).toBe("# two");
    expect(git(remote, "rev-list", "--count", "chore/release")).toBe("2");
    expect(pulls.update).toHaveBeenCalledWith(expect.objectContaining({ pull_number: 7 }));
  });
});
