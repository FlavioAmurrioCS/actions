import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const inputs = new Map<string, string>();
let runStderr = "";
const onPath = new Set<string>();

vi.mock("@actions/core", () => ({
  getInput: vi.fn((name: string) => inputs.get(name) ?? ""),
  getBooleanInput: vi.fn((name: string) => (inputs.get(name) ?? "true") === "true"),
  info: vi.fn(),
  warning: vi.fn(),
  setOutput: vi.fn(),
  setFailed: vi.fn(),
}));
vi.mock("@actions/io", () => ({
  which: vi.fn(async (tool: string) => (onPath.has(tool) ? `/usr/bin/${tool}` : "")),
}));
vi.mock("@actions/exec", () => ({
  getExecOutput: vi.fn(async (tool: string, args: string[]) => {
    if (args[0] === "--version") return { exitCode: 0, stdout: `${tool} 1.2.3\n`, stderr: "" };
    if (args.join(" ") === "cache dir")
      return { exitCode: 0, stdout: "/home/u/.cache/prek\n", stderr: "" };
    return { exitCode: 0, stdout: "ok......Passed\n- hook id: ok\n", stderr: runStderr };
  }),
}));
vi.mock("@actions/cache", () => ({
  isFeatureAvailable: vi.fn(() => true),
  restoreCache: vi.fn(async (): Promise<string | undefined> => undefined),
  saveCache: vi.fn(async () => 1),
}));

const core = await import("@actions/core");
const cache = await import("@actions/cache");
const { getExecOutput } = await import("@actions/exec");
const { cacheDir, main, resolveRunner } = await import("../src/actions/pre-commit.ts");

beforeEach(async () => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  inputs.clear();
  onPath.clear();
  runStderr = "";
  inputs.set("fragment-dir", await mkdtemp(join(tmpdir(), "pre-commit-main-")));
  // Point the pre-commit cache at a folder that exists so saving is attempted.
  process.env.PRE_COMMIT_HOME = tmpdir();
});

describe("resolveRunner", () => {
  it("prefers pre-commit, then prek", async () => {
    onPath.add("prek");
    expect(await resolveRunner("auto")).toBe("prek");
    onPath.add("pre-commit");
    expect(await resolveRunner("")).toBe("pre-commit");
  });

  it("uses an explicit runner without looking at PATH", async () => {
    expect(await resolveRunner("prek")).toBe("prek");
  });

  it("fails clearly when neither is installed or the name is wrong", async () => {
    await expect(resolveRunner("auto")).rejects.toThrow(/Neither pre-commit nor prek/);
    await expect(resolveRunner("lefthook")).rejects.toThrow(/Unknown runner/);
  });
});

describe("cacheDir", () => {
  it("follows PRE_COMMIT_HOME for pre-commit and asks prek for its own", async () => {
    process.env.PRE_COMMIT_HOME = "/custom/pc";
    expect(await cacheDir("pre-commit")).toBe("/custom/pc");
    expect(await cacheDir("prek")).toBe("/home/u/.cache/prek");
  });
});

describe("main", () => {
  it("runs the detected runner and names it in the outputs", async () => {
    onPath.add("prek");
    inputs.set("args", "--all-files");
    await main();
    expect(getExecOutput).toHaveBeenCalledWith(
      "prek",
      ["run", "--all-files", "--verbose", "--color=never"],
      expect.anything(),
    );
    expect(core.setOutput).toHaveBeenCalledWith("result", "success");
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it("restores the hook cache, then saves it on a miss", async () => {
    onPath.add("pre-commit");
    await main();
    const key = vi.mocked(cache.restoreCache).mock.calls[0]![1];
    expect(key).toMatch(/^pre-commit-hooks-v1\|.*\|pre-commit 1\.2\.3\|/);
    expect(cache.saveCache).toHaveBeenCalledWith([tmpdir()], key);
  });

  it("doesn't save after an exact hit", async () => {
    onPath.add("pre-commit");
    vi.mocked(cache.restoreCache).mockResolvedValueOnce("hit");
    await main();
    expect(cache.saveCache).not.toHaveBeenCalled();
  });

  it("skips the cache when disabled", async () => {
    onPath.add("pre-commit");
    inputs.set("cache", "false");
    await main();
    expect(cache.restoreCache).not.toHaveBeenCalled();
  });

  it("only warns when the cache fails", async () => {
    onPath.add("pre-commit");
    vi.mocked(cache.restoreCache).mockRejectedValueOnce(new Error("cache service down"));
    await main();
    expect(core.warning).toHaveBeenCalledWith(expect.stringContaining("cache service down"));
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it("passes skip to the runner as SKIP, added to the environment's", async () => {
    onPath.add("prek");
    vi.stubEnv("SKIP", "ryl");
    inputs.set("skip", "vale\nzizmor");
    await main();
    const options = vi.mocked(getExecOutput).mock.calls.find((c) => c[1]![0] === "run")![2]!;
    expect(options.env?.SKIP).toBe("ryl,vale,zizmor");
    expect(options.env?.PATH).toBe(process.env.PATH);
  });

  it("leaves the environment alone without skip", async () => {
    onPath.add("prek");
    await main();
    const options = vi.mocked(getExecOutput).mock.calls.find((c) => c[1]![0] === "run")![2]!;
    expect(options.env).toBeUndefined();
  });

  it("warns about skip ids missing from the pre-commit config", async () => {
    onPath.add("pre-commit");
    const dir = await mkdtemp(join(tmpdir(), "pre-commit-config-"));
    const config = join(dir, "config.yaml");
    await writeFile(config, "repos:\n  - repo: local\n    hooks:\n      - id: vale\n");
    inputs.set("args", `--all-files -c ${config}`);
    inputs.set("skip", "vale,valee");
    await main();
    expect(core.warning).toHaveBeenCalledTimes(1);
    expect(core.warning).toHaveBeenCalledWith(expect.stringContaining('"valee" matches no hook'));
    // The summary names only ids that turned a hook off.
    const fragment = JSON.parse(
      await readFile(vi.mocked(core.setOutput).mock.calls[1]![1], "utf8"),
    );
    expect(fragment.summary).toMatch(/\(skip: vale\)$/);
  });

  it("turns prek's unmatched selector warning into an annotation", async () => {
    onPath.add("prek");
    inputs.set("skip", "valee");
    runStderr = "warning: selector `SKIP=valee` did not match any hooks\n";
    await main();
    expect(core.warning).toHaveBeenCalledWith(expect.stringContaining('"valee" matches no hook'));
  });
});
