import { describe, expect, it } from "vite-plus/test";
import {
  buildPreCommitFragment,
  configFile,
  configuredHookIds,
  mergeSkip,
  parseSkip,
} from "../src/actions/pre-commit.ts";

describe("parseSkip", () => {
  it("reads one id per line, with comments", () => {
    expect(parseSkip("vale\n# slow in CI\nzizmor\n\n")).toEqual(["vale", "zizmor"]);
  });

  it("reads comma-separated ids, like SKIP", () => {
    expect(parseSkip(" vale, zizmor ,")).toEqual(["vale", "zizmor"]);
  });

  it("reads a JSON array", () => {
    expect(parseSkip('["vale", " zizmor"]')).toEqual(["vale", "zizmor"]);
  });

  it("skips nothing when empty", () => {
    expect(parseSkip("")).toEqual([]);
    expect(parseSkip("[]")).toEqual([]);
  });

  it("fails on a bad JSON array", () => {
    expect(() => parseSkip("[vale")).toThrow(/isn't a JSON array/);
    expect(() => parseSkip('["vale", 1]')).toThrow(/array of strings/);
  });
});

describe("mergeSkip", () => {
  it("adds to SKIP from the environment without duplicates", () => {
    expect(mergeSkip("vale,ryl", ["ryl", "zizmor"])).toEqual(["vale", "ryl", "zizmor"]);
    expect(mergeSkip(undefined, [])).toEqual([]);
    expect(mergeSkip("", ["vale"])).toEqual(["vale"]);
  });
});

describe("configFile", () => {
  it("follows -c and --config in args", () => {
    expect(configFile(["-c", "ci.yaml", "--all-files"])).toBe("ci.yaml");
    expect(configFile(["--config", "ci.yaml"])).toBe("ci.yaml");
    expect(configFile(["--config=ci.yaml"])).toBe("ci.yaml");
  });
});

describe("configuredHookIds", () => {
  it("collects hook ids and aliases", () => {
    const config = [
      "repos:",
      "  - repo: https://github.com/example/hooks",
      "    rev: v1",
      "    hooks:",
      "      - id: vale",
      "      - id: 'ryl-check' # yaml",
      "        alias: ryl",
      "  - repo: local",
      "    hooks:",
      '      - id: "vp-check"',
      "        name: vp check",
    ].join("\n");
    expect([...configuredHookIds(config)]).toEqual(["vale", "ryl-check", "ryl", "vp-check"]);
  });
});

describe("buildPreCommitFragment", () => {
  it("names skipped ids in the summary", () => {
    const run = {
      hooks: [
        { name: "a", id: "a", status: "success" as const, modifiedFiles: false, output: "" },
        { name: "b", id: "b", status: "skipped" as const, modifiedFiles: false, output: "" },
      ],
      other: "",
    };
    const options = { id: "pc", title: "pc", exitCode: 0, command: "pre-commit run" };
    expect(buildPreCommitFragment(run, { ...options, skip: ["b"] }).summary).toBe(
      "1 passed · 0 failed · 1 skipped (skip: b)",
    );
    expect(buildPreCommitFragment(run, options).summary).toBe("1 passed · 0 failed · 1 skipped");
  });
});
