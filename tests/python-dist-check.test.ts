import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const inputs = new Map<string, string>();
const errors: string[] = [];
const summary = {
  addHeading: vi.fn(() => summary),
  addRaw: vi.fn(() => summary),
  addTable: vi.fn(() => summary),
  write: vi.fn(async () => summary),
};
vi.mock("@actions/core", () => ({
  getInput: vi.fn((name: string) => inputs.get(name) ?? ""),
  info: vi.fn(),
  error: vi.fn((message: string) => errors.push(message)),
  summary,
}));

type Result = { exitCode: number; stdout: string; stderr: string };
const calls: [string, string[]][] = [];
let respond: (tool: string, args: string[]) => Result;
vi.mock("@actions/exec", () => ({
  getExecOutput: vi.fn(async (tool: string, args: string[]) => {
    calls.push([tool, args]);
    return respond(tool, args);
  }),
}));

const { findDistributions, lastWord, main, normalizeVersion } =
  await import("../src/actions/python-dist-check.ts");

const ok = (stdout: string): Result => ({ exitCode: 0, stdout, stderr: "" });
const uvVersion = ok(JSON.stringify({ package_name: "demo", version: "1.2.0", commit_info: null }));

let dir: string;
const WHEEL = "demo-1.2.0-py3-none-any.whl";
const SDIST = "demo-1.2.0.tar.gz";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dist-check-"));
  mkdirSync(join(dir, "dist"));
  for (const name of [WHEEL, SDIST, "notes.txt"]) {
    writeFileSync(join(dir, "dist", name), "");
  }
  inputs.clear();
  inputs.set("dist-dir", join(dir, "dist"));
  errors.length = 0;
  calls.length = 0;
  vi.clearAllMocks();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The distribution a call ran, by file name. */
const distOf = (args: string[]) => {
  const flag = args.findIndex((arg) => arg === "--from" || arg === "--with");
  return flag < 0 ? undefined : args[flag + 1]?.split("/").pop();
};

describe("normalizeVersion", () => {
  it("drops a leading v and the leading zeros in each number", () => {
    expect(normalizeVersion("v2026.01.05")).toBe("2026.1.5");
    expect(normalizeVersion(" 1.0.10 ")).toBe("1.0.10");
    expect(normalizeVersion("V1.2.3RC01")).toBe("1.2.3rc1");
  });
});

describe("lastWord", () => {
  it("takes the version from a --version line", () => {
    expect(lastWord("yurt 1.2.3\n")).toBe("1.2.3");
    expect(lastWord("demo, version 0.4.0")).toBe("0.4.0");
    expect(lastWord("")).toBe("");
  });
});

describe("findDistributions", () => {
  it("lists wheels and source archives, and nothing else", () => {
    expect(findDistributions(join(dir, "dist")).map((p) => p.split("/").pop())).toEqual([
      WHEEL,
      SDIST,
    ]);
  });

  it("fails on an empty or missing folder", () => {
    mkdirSync(join(dir, "empty"));
    expect(() => findDistributions(join(dir, "empty"))).toThrow(/has no \.whl or \.tar\.gz/);
    expect(() => findDistributions(join(dir, "missing"))).toThrow(/doesn't exist/);
  });
});

describe("main", () => {
  it("runs the command in each distribution and compares with uv version", async () => {
    inputs.set("command", "demo");
    respond = (tool) => (tool === "uv" ? uvVersion : ok("demo 1.2.0\n"));
    await main();
    expect(calls.map(([tool, args]) => [tool, distOf(args)])).toEqual([
      ["uv", undefined],
      ["uvx", WHEEL],
      ["uvx", SDIST],
    ]);
    expect(calls[1]?.[1]).toEqual([
      "--isolated",
      "--from",
      resolve(dir, "dist", WHEEL),
      "demo",
      "--version",
    ]);
    expect(errors).toEqual([]);
    expect(summary.write).toHaveBeenCalledOnce();
  });

  it("checks the metadata of the project's package without a command", async () => {
    respond = (tool) => (tool === "uv" && calls.length === 1 ? uvVersion : ok("1.2.0\n"));
    await main();
    const [, run] = calls[1] ?? [];
    expect(run?.slice(0, 4)).toEqual(["run", "--isolated", "--no-project", "--with"]);
    expect(run?.at(-1)).toBe("demo");
    expect(errors).toEqual([]);
  });

  it("compares a tag with leading zeros, and skips uv version when both are set", async () => {
    inputs.set("version", "v2026.01.05");
    inputs.set("package", "system-hooks");
    respond = () => ok("2026.1.5\n");
    await main();
    expect(calls).toHaveLength(2);
    expect(calls.every(([, args]) => args.at(-1) === "system-hooks")).toBe(true);
  });

  it("reports each distribution with the wrong version, then fails", async () => {
    inputs.set("command", "demo");
    inputs.set("version", "1.2.0");
    respond = (_tool, args) => ok(distOf(args) === WHEEL ? "demo 1.1.0" : "demo 1.2.0");
    await expect(main()).rejects.toThrow("1 of 2 distributions didn't report 1.2.0.");
    expect(errors).toEqual([`${join(dir, "dist", WHEEL)} reported 1.1.0, expected 1.2.0.`]);
    const table = (summary.addTable.mock.calls[0] as unknown[][])[0] as string[][];
    expect(table.slice(1).map((row) => row.slice(1))).toEqual([
      ["1.1.0", "❌ expected 1.2.0"],
      ["1.2.0", "✅"],
    ]);
  });

  it("reports a distribution that fails to run, and still checks the rest", async () => {
    inputs.set("command", "demo");
    inputs.set("version", "1.2.0");
    respond = (_tool, args) =>
      distOf(args) === SDIST
        ? { exitCode: 2, stdout: "", stderr: "error: build failed\n  missing backend" }
        : ok("demo 1.2.0");
    await expect(main()).rejects.toThrow("1 of 2 distributions");
    expect(calls).toHaveLength(2);
    expect(errors).toEqual([
      `${join(dir, "dist", SDIST)}: uvx exited with 2:\nerror: build failed\n  missing backend`,
    ]);
  });

  it("asks for version and package when uv version fails", async () => {
    respond = () => ({ exitCode: 2, stdout: "", stderr: "error: No `project` table found" });
    await expect(main()).rejects.toThrow(/uv version failed, so set version and package/);
  });
});
