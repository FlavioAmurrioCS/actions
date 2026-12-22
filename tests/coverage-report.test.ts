import { readFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const inputs = new Map<string, string>();
let changes: { base: string; files: Map<string, Set<number>> } | undefined;

vi.mock("@actions/core", () => ({
  getInput: vi.fn((name: string) => inputs.get(name) ?? ""),
  getBooleanInput: vi.fn((name: string) => inputs.get(name) === "true"),
  info: vi.fn(),
  warning: vi.fn(),
  setOutput: vi.fn(),
  setFailed: vi.fn(),
}));
vi.mock("../src/lib/diff.ts", () => ({
  repoRoot: vi.fn(async () => "/home/runner/work/shop/shop"),
  changedLines: vi.fn(async () => changes),
}));

const core = await import("@actions/core");
const {
  annotateUncovered,
  buildCoverageResult,
  formatRanges,
  main,
  mergeCoverage,
  mergeReports,
  parseCoverage,
  reportFormat,
  pathResolver,
  percent,
  lineRatio,
  branchRatio,
} = await import("../src/actions/coverage-report.ts");

const fixture = (name: string) =>
  readFileSync(new URL(`fixtures/coverage/${name}`, import.meta.url), "utf8");
const SHOP = "/home/runner/work/shop/shop";
const ACTIONS = "/home/runner/work/actions/actions";
const noFiles = () => false;
const parse = (name: string, root: string) =>
  parseCoverage(fixture(name), pathResolver(root, noFiles));
const totals = (coverage: ReturnType<typeof parse>) => ({
  lines: lineRatio(coverage.values()),
  branches: branchRatio(coverage.values()),
});

describe("parsing", () => {
  it("reads coverage.py's Cobertura, with paths from its source root", () => {
    const coverage = parse("pytest-cobertura.xml", SHOP);
    expect([...coverage.keys()]).toEqual(["src/shop/__init__.py", "src/shop/cart.py"]);
    expect(totals(coverage)).toEqual({
      lines: { covered: 9, total: 13 },
      branches: { covered: 3, total: 6 },
    });
    expect(coverage.get("src/shop/cart.py")!.lines.get(4)).toBe(0);
  });

  it("reads the same numbers from coverage.py's LCOV", () => {
    expect(totals(parse("pytest-lcov.info", SHOP))).toEqual(
      totals(parse("pytest-cobertura.xml", SHOP)),
    );
  });

  it("reads Vitest's Cobertura without counting the method lines twice", () => {
    const coverage = parse("vitest-cobertura.xml", ACTIONS);
    expect([...coverage.keys()]).toEqual(["src/lib/changelog.ts", "src/lib/github-env.ts"]);
    expect(totals(coverage).lines).toEqual({ covered: 16, total: 19 });
  });

  it("reads Vitest's LCOV, which also counts branches on lines without statements", () => {
    const coverage = parse("vitest-lcov.info", ACTIONS);
    expect(totals(coverage)).toEqual({
      lines: { covered: 16, total: 19 },
      branches: { covered: 20, total: 24 },
    });
  });

  it("prefers a path that exists, and keeps paths outside the root as written", () => {
    const exists = (path: string) => path === `${SHOP}/src/shop/cart.py`;
    const resolve = pathResolver(SHOP, exists);
    expect(resolve(["/elsewhere/shop/cart.py", "shop/cart.py", "src/shop/cart.py"])).toBe(
      "src/shop/cart.py",
    );
    expect(resolve(["/elsewhere/x.py"])).toBe("/elsewhere/x.py");
  });

  it("rejects files that aren't coverage reports", () => {
    expect(() => parseCoverage("<testsuites/>", pathResolver(SHOP, noFiles))).toThrow(/<coverage>/);
    expect(() => parseCoverage("hello", pathResolver(SHOP, noFiles))).toThrow(/SF:/);
  });

  it("merges reports: hits add up, branches take the best", () => {
    const merged = mergeCoverage(
      parse("pytest-lcov.info", SHOP),
      parse("pytest-cobertura.xml", SHOP),
    );
    expect(merged.get("src/shop/cart.py")!.lines.get(1)).toBe(2);
    expect(totals(merged)).toEqual(totals(parse("pytest-lcov.info", SHOP)));
  });

  it("merges named branches: a branch stays missed only when every report missed it", () => {
    // The other run took line 3's other branch: 4 instead of 5.
    const cobertura = fixture("pytest-cobertura.xml");
    const other = cobertura.replace(
      'number="3" hits="1" branch="true" condition-coverage="50% (1/2)" missing-branches="4"',
      'number="3" hits="1" branch="true" condition-coverage="50% (1/2)" missing-branches="5"',
    );
    const lcov = fixture("pytest-lcov.info");
    const otherLcov = lcov
      .replace("BRDA:3,0,jump to line 4,0", "BRDA:3,0,jump to line 4,1")
      .replace("BRDA:3,0,jump to line 5,1", "BRDA:3,0,jump to line 5,0");
    const resolve = pathResolver(SHOP, noFiles);
    for (const [a, b] of [
      [cobertura, other],
      [lcov, otherLcov],
    ]) {
      const merged = mergeCoverage(parseCoverage(a!, resolve), parseCoverage(b!, resolve));
      expect(merged.get("src/shop/cart.py")!.branches.get(3)).toMatchObject({
        covered: 2,
        total: 2,
      });
      expect(totals(merged).branches).toEqual({ covered: 4, total: 6 });
    }
  });

  it("merges each format first, so mixed formats in any order keep the union", () => {
    // Like a Python matrix that alternates formats: the runs take line 3's two branches.
    const resolve = pathResolver(SHOP, noFiles);
    const cobertura = fixture("pytest-cobertura.xml");
    const otherCobertura = cobertura.replace(
      'condition-coverage="50% (1/2)" missing-branches="4"',
      'condition-coverage="50% (1/2)" missing-branches="5"',
    );
    const lcov = fixture("pytest-lcov.info");
    const otherLcov = lcov
      .replace("BRDA:3,0,jump to line 4,0", "BRDA:3,0,jump to line 4,1")
      .replace("BRDA:3,0,jump to line 5,1", "BRDA:3,0,jump to line 5,0");
    const reports = [cobertura, lcov, otherCobertura, otherLcov].map((text) => ({
      format: reportFormat(text),
      coverage: parseCoverage(text, resolve),
    }));
    for (const order of [reports, [...reports].reverse()]) {
      const merged = mergeReports(order);
      expect(merged.get("src/shop/cart.py")!.branches.get(3)).toMatchObject({
        covered: 2,
        total: 2,
      });
      expect(merged.get("src/shop/cart.py")!.lines.get(1)).toBe(4);
    }
  });

  it("merges reports with counts only last, so they don't hide named branches", () => {
    const report = (missing: string | undefined) => `<?xml version="1.0" ?>
<coverage><sources><source>${SHOP}</source></sources><packages><package><classes>
<class filename="a.py"><lines><line number="1" hits="1" branch="true" condition-coverage="50% (1/2)"${
      missing === undefined ? "" : ` missing-branches="${missing}"`
    }/></lines></class>
</classes></package></packages></coverage>`;
    const resolve = pathResolver(SHOP, noFiles);
    const reports = [report("2"), report("3"), report(undefined)].map((text) => ({
      format: reportFormat(text),
      coverage: parseCoverage(text, resolve),
    }));
    const [a, b, counts] = reports;
    for (const order of [
      [a!, b!, counts!],
      [a!, counts!, b!],
      [counts!, a!, b!],
    ]) {
      expect(mergeReports(order).get("a.py")!.branches.get(1)).toMatchObject({
        covered: 2,
        total: 2,
      });
    }
  });

  it("merges counts without names, such as Vitest's Cobertura, by the best count", () => {
    const vitest = parse("vitest-cobertura.xml", ACTIONS);
    const line = [...vitest.get("src/lib/github-env.ts")!.branches.values()][0]!;
    expect(line.missed).toBeUndefined();
    const merged = mergeCoverage(parse("vitest-cobertura.xml", ACTIONS), vitest);
    expect(totals(merged).branches).toEqual(totals(vitest).branches);
    // Names of different kinds don't compare, so mixed formats fall back to counts.
    const mixed = mergeCoverage(
      parse("pytest-lcov.info", SHOP),
      parse("pytest-cobertura.xml", SHOP),
    );
    expect(totals(mixed).branches).toEqual({ covered: 3, total: 6 });
  });

  it("rounds percentages down, so 99.96% isn't shown as 100%", () => {
    expect(percent({ covered: 2499, total: 2500 })).toBe(99.9);
    expect(percent({ covered: 0, total: 0 })).toBeUndefined();
  });
});

describe("buildCoverageResult", () => {
  const options = { id: "coverage", title: "Coverage" };
  const cart = (...lines: number[]) => ({
    base: "origin/main",
    files: new Map([["src/shop/cart.py", new Set(lines)]]),
  });

  it("reports the changed lines, with uncovered runs that skip lines without data", () => {
    // 3, 8 and 9 are covered; 4 and 10 aren't; 6 and 7 have no data.
    const result = buildCoverageResult(
      parse("pytest-lcov.info", SHOP),
      cart(3, 4, 6, 7, 8, 9, 10),
      options,
    );
    expect(result.fragment).toMatchObject({
      status: "success",
      summary: "69.2% lines · 50% branches · 3/5 changed lines covered",
      itemsSummary: "1 changed file",
      items: [
        {
          name: "src/shop/cart.py",
          status: "neutral",
          note: "3/5 changed lines · not covered: 4, 10",
        },
      ],
    });
    expect(result.diffCoverage).toBe(60);
    expect(result.fragment.details).toContain("| `src/shop/cart.py` | 69.2% | 3/5 |");
  });

  it("joins uncovered lines into ranges across lines without data", () => {
    const result = buildCoverageResult(
      parse("pytest-lcov.info", SHOP),
      cart(13, 14, 15, 16, 17),
      options,
    );
    expect(result.changedFiles[0]!.uncovered).toEqual([
      [13, 13],
      [17, 17],
    ]);
    expect(
      formatRanges([
        [40, 42],
        [57, 57],
      ]),
    ).toBe("40–42, 57");
  });

  it("fails the section below a minimum", () => {
    const result = buildCoverageResult(parse("pytest-lcov.info", SHOP), cart(4, 5), {
      ...options,
      minCoverage: 80,
      minDiffCoverage: 75,
    });
    expect(result.fragment.status).toBe("failure");
    expect(result.missed).toEqual([
      "line coverage 69.2% is below 80%",
      "changed-line coverage 50% is below 75%",
    ]);
    expect(result.fragment.items![0]!.status).toBe("failure");
    expect(result.fragment.summary).toBe(
      "69.2% lines (minimum 80%) · 50% branches · 1/2 changed lines covered (50%, minimum 75%)",
    );
    expect(result.fragment.detailsOpen).toBe(true);
  });

  it("is neutral when the PR changes no lines with coverage data", () => {
    const changes = { base: "origin/main", files: new Map([["README.md", new Set([1])]]) };
    const result = buildCoverageResult(parse("pytest-lcov.info", SHOP), changes, options);
    expect(result.fragment.status).toBe("neutral");
    expect(result.fragment.summary).toBe("69.2% lines · 50% branches · no changed lines to cover");
    expect(result.fragment.items).toBeUndefined();
  });

  it("reports the total alone without a base, such as on a push", () => {
    const result = buildCoverageResult(parse("pytest-lcov.info", SHOP), undefined, options);
    expect(result.fragment).toMatchObject({
      status: "success",
      summary: "69.2% lines · 50% branches",
    });
  });
});

describe("annotateUncovered", () => {
  beforeEach(() => vi.clearAllMocks());
  const file = (path: string, runs: number) => ({
    path,
    changed: { covered: 0, total: runs },
    uncovered: Array.from({ length: runs }, (_, i): [number, number] => [i * 2 + 1, i * 2 + 1]),
    file: { lines: new Map(), branches: new Map() },
  });

  it("stays within GitHub's 10 warnings per step, and the last says how many it left out", () => {
    annotateUncovered([file("a.py", 7), file("b.py", 5)]);
    expect(core.warning).toHaveBeenCalledTimes(10);
    expect(core.warning).toHaveBeenLastCalledWith(
      "Line 5 isn't covered by tests. 2 more uncovered runs of changed lines, without annotations. The coverage section lists them all.",
      { title: "Not covered", file: "b.py", startLine: 5, endLine: 5 },
    );
    expect(core.warning).toHaveBeenNthCalledWith(9, "Line 3 isn't covered by tests.", {
      title: "Not covered",
      file: "b.py",
      startLine: 3,
      endLine: 3,
    });
  });

  it("annotates every run up to the limit", () => {
    annotateUncovered([file("a.py", 10)]);
    expect(core.warning).toHaveBeenCalledTimes(10);
    expect(core.warning).toHaveBeenLastCalledWith(
      "Line 19 isn't covered by tests.",
      expect.objectContaining({ file: "a.py" }),
    );
  });
});

describe("main", () => {
  let dir: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    inputs.clear();
    changes = { base: "origin/main", files: new Map([["src/shop/cart.py", new Set([3, 4, 5])]]) };
    dir = await mkdtemp(join(tmpdir(), "coverage-"));
    inputs.set("fragment-dir", join(dir, "fragments"));
  });

  const written = () =>
    JSON.parse(readFileSync(join(dir, "fragments", "coverage.json"), "utf8")) as {
      status: string;
      summary: string;
    };

  it("merges every report and sets the outputs", async () => {
    await writeFile(join(dir, "a.xml"), fixture("pytest-cobertura.xml"));
    await writeFile(join(dir, "b.lcov"), fixture("pytest-lcov.info"));
    inputs.set("files", `${dir}/a.xml\n${dir}/b.lcov`);
    await main();
    expect(written().summary).toBe("69.2% lines · 50% branches · 2/3 changed lines covered");
    expect(core.setOutput).toHaveBeenCalledWith("coverage", "69.2");
    expect(core.setOutput).toHaveBeenCalledWith("diff-coverage", "66.6");
    expect(core.warning).not.toHaveBeenCalled();
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it("annotates uncovered changed lines when asked", async () => {
    await writeFile(join(dir, "a.lcov"), fixture("pytest-lcov.info"));
    inputs.set("files", `${dir}/a.lcov`);
    inputs.set("annotate", "true");
    await main();
    expect(core.warning).toHaveBeenCalledWith("Line 4 isn't covered by tests.", {
      title: "Not covered",
      file: "src/shop/cart.py",
      startLine: 4,
      endLine: 4,
    });
  });

  it("fails the step below a minimum only when asked", async () => {
    await writeFile(join(dir, "a.lcov"), fixture("pytest-lcov.info"));
    inputs.set("files", `${dir}/a.lcov`);
    inputs.set("min-coverage", "90%");
    await main();
    expect(written().status).toBe("failure");
    expect(core.setFailed).not.toHaveBeenCalled();
    inputs.set("fail-on-threshold", "true");
    await main();
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining("69.2% is below 90%"));
  });

  it("warns without a report, and rejects bad inputs", async () => {
    inputs.set("files", `${dir}/missing.xml`);
    await main();
    expect(written()).toMatchObject({ status: "neutral", summary: "No coverage report found" });
    inputs.set("min-coverage", "120");
    await expect(main()).rejects.toThrow(/percentage from 0 to 100/);
  });

  it("fails on a report it can't read", async () => {
    await writeFile(join(dir, "bad.xml"), "<testsuites/>");
    inputs.set("files", `${dir}/bad.xml`);
    await expect(main()).rejects.toThrow(/Couldn't read .*bad\.xml: no <coverage> root/);
  });
});
