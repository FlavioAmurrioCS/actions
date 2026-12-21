import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { readFragments } from "../src/lib/fragment.ts";

// Real changie and git in a temporary repository; only @actions/core is mocked.
const inputs = new Map<string, string>();
const outputs = new Map<string, string>();
vi.mock("@actions/core", () => ({
  getInput: vi.fn((name: string) => inputs.get(name) ?? ""),
  setOutput: vi.fn((name: string, value: string) => outputs.set(name, value)),
  info: vi.fn(),
  notice: vi.fn(),
}));

const { main, resolveVersion, changieDirs } = await import("../src/actions/changie.ts");

const root = process.cwd();
let repo: string;

function sh(cmd: string, ...args: string[]) {
  return execFileSync(cmd, args, { cwd: repo, encoding: "utf8" }).trim();
}

function addFragment(kind: string, body: string) {
  sh("changie", "new", "--kind", kind, "--body", body);
}

beforeEach(() => {
  inputs.clear();
  outputs.clear();
  repo = mkdtempSync(join(tmpdir(), "changie-"));
  mkdirSync(join(repo, ".changes/unreleased"), { recursive: true });
  copyFileSync(join(root, ".changie.yaml"), join(repo, ".changie.yaml"));
  copyFileSync(join(root, ".changes/header.tpl.md"), join(repo, ".changes/header.tpl.md"));
  sh("git", "init", "-q");
  inputs.set("fragment-dir", join(repo, "fragments"));
  process.chdir(repo);
});

afterEach(() => {
  process.chdir(root);
});

describe("resolveVersion", () => {
  it("uses the initial version before the first release, then bumps by kind", async () => {
    addFragment("Added", "first");
    expect(await resolveVersion("auto", "v1.0.0")).toBe("v1.0.0");
    expect(await resolveVersion("auto", "")).toBe("v0.1.0");
    expect(await resolveVersion("v2.3.4", "v1.0.0")).toBe("v2.3.4");
    await expect(resolveVersion("1.0", "")).rejects.toThrow(/vX\.Y\.Z/);
  });
});

describe("changieDirs", () => {
  it("reads the folders from .changie.yaml", async () => {
    expect(await changieDirs()).toEqual({ changes: ".changes", unreleased: ".changes/unreleased" });
  });
});

describe("batch", () => {
  it("rolls fragments into a release and writes a fragment for sticky-pr", async () => {
    addFragment("Added", "A new action.");
    inputs.set("initial-version", "v1.0.0");
    vi.stubEnv("GITHUB_SHA", "abc1234def");
    vi.stubEnv("GITHUB_EVENT_PATH", "");
    await main();
    vi.unstubAllEnvs();

    expect(outputs.get("changed")).toBe("true");
    expect(outputs.get("version")).toBe("v1.0.0");
    expect(outputs.get("notes-file")).toBe(".changes/v1.0.0.md");
    expect(readFileSync("CHANGELOG.md", "utf8")).toMatch(/## v1\.0\.0 - \d{4}-\d{2}-\d{2}/);

    const [fragment] = await readFragments(inputs.get("fragment-dir")!);
    expect(fragment).toMatchObject({
      id: "changie",
      title: "Release v1.0.0",
      sha: "abc1234def",
      summary: "Rolls 1 changelog entry into `v1.0.0`",
      // Nested under the section title, and shown expanded.
      details: "#### Added\n\n- A new action.",
      detailsOpen: true,
    });
  });

  it("bumps the patch version after a release for a Fixed entry", async () => {
    addFragment("Added", "A new action.");
    sh("changie", "batch", "v1.0.0");
    addFragment("Fixed", "A bug.");
    await main();
    expect(outputs.get("version")).toBe("v1.0.1");
  });

  it("does nothing without fragments", async () => {
    await main();
    expect(outputs.get("changed")).toBe("false");
    expect(existsSync("CHANGELOG.md")).toBe(false);
  });

  it("refuses a version whose tag exists", async () => {
    writeFileSync("x", "");
    sh("git", "add", "x");
    sh("git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x");
    sh("git", "tag", "v1.0.0");
    addFragment("Added", "A new action.");
    inputs.set("version", "v1.0.0");
    await expect(main()).rejects.toThrow(/Tag v1\.0\.0 already exists/);
  });
});

describe("latest", () => {
  it("reports nothing before the first release, then the latest version", async () => {
    inputs.set("command", "latest");
    await main();
    expect(outputs.get("version")).toBe("");

    addFragment("Added", "A new action.");
    sh("changie", "batch", "v1.0.0");
    await main();
    expect(outputs.get("version")).toBe("v1.0.0");
    expect(outputs.get("notes-file")).toBe(".changes/v1.0.0.md");
  });
});
