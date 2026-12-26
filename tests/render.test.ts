import { describe, expect, it } from "vite-plus/test";
import type { Fragment } from "../src/lib/fragment.ts";
import {
  buildComment,
  commentMarker,
  compareRuns,
  parseRuns,
  parseSections,
  renderSection,
  type Run,
  truncateMarkdown,
} from "../src/lib/render.ts";

const HEAD = "1111111aaaaaaa";
const OLD = "2222222bbbbbbb";

function fragment(overrides: Partial<Fragment> = {}): Fragment {
  return { version: 1, id: "lint", title: "lint", status: "success", sha: HEAD, ...overrides };
}

describe("renderSection", () => {
  it("renders title, meta line, items and details", () => {
    const md = renderSection(
      fragment({
        status: "failure",
        summary: "1 passed · 1 failed",
        runUrl: "https://example.test/run",
        items: [
          { name: "a", status: "success" },
          { name: "b", status: "failure", note: "exit code 1" },
        ],
        details: "boom",
      }),
    );
    expect(md).toContain("### :x: lint");
    expect(md).toContain("1 passed · 1 failed · `1111111` · [View run](https://example.test/run)");
    expect(md).toContain("<details open>\n<summary>2 checks</summary>");
    expect(md).toContain("- :x: `b` — exit code 1");
    expect(md).toContain("<summary>Details</summary>\n\nboom");
  });

  it("shows details expanded when the fragment asks", () => {
    const md = renderSection(fragment({ details: "notes", detailsOpen: true }));
    expect(md).toContain("<details open>\n<summary>Details</summary>\n\nnotes");
  });

  it("uses the fragment's own label over the items", () => {
    const md = renderSection(
      fragment({ itemsSummary: "2 failed tests", items: [{ name: "a", status: "failure" }] }),
    );
    expect(md).toContain("<summary>2 failed tests</summary>");
  });

  it("collapses items when nothing failed", () => {
    const md = renderSection(fragment({ items: [{ name: "a", status: "success" }] }));
    expect(md).toContain("<details>\n<summary>1 check</summary>");
  });
});

describe("truncateMarkdown", () => {
  it("leaves short text alone", () => {
    expect(truncateMarkdown("short", 10)).toBe("short");
  });

  it("closes an open code fence of the same length", () => {
    const cut = truncateMarkdown("````text\nline with ``` inside\nmore\n````", 29);
    expect(cut.split("\n").slice(0, 3)).toEqual(["````text", "line with ``` inside", "````"]);
    expect(cut).toContain("truncated");
  });
});

describe("buildComment", () => {
  it("starts with the marker and wraps each section", () => {
    const body = buildComment({ key: "pr-report", fragments: [fragment()], headSha: HEAD });
    expect(body.startsWith(commentMarker("pr-report"))).toBe(true);
    expect(parseSections(body)).toEqual([
      { id: "lint", sha: HEAD, content: renderSection(fragment()) },
    ]);
  });

  it("puts sections with an order first, then the rest by id", () => {
    const body = buildComment({
      key: "k",
      fragments: [
        fragment({ id: "b" }),
        fragment({ id: "second", order: 2 }),
        fragment({ id: "a" }),
        fragment({ id: "first", order: 1 }),
      ],
    });
    expect(parseSections(body).map((s) => s.id)).toEqual(["first", "second", "a", "b"]);
  });

  it("replaces matching sections in place and keeps the others", () => {
    const existing = buildComment({
      key: "k",
      fragments: [fragment({ id: "lint", sha: OLD }), fragment({ id: "tests", sha: OLD })],
      headSha: OLD,
    });
    const body = buildComment({
      key: "k",
      fragments: [fragment({ id: "lint", status: "failure" }), fragment({ id: "build" })],
      existingBody: existing,
      headSha: HEAD,
    });
    const sections = parseSections(body);
    expect(sections.map((s) => [s.id, s.sha])).toEqual([
      ["lint", HEAD],
      ["tests", OLD],
      ["build", HEAD],
    ]);
    expect(sections[0]!.content).toContain(":x: lint");
  });

  it("marks kept sections from another commit as outdated, once", () => {
    const existing = buildComment({
      key: "k",
      fragments: [fragment({ id: "tests", sha: OLD })],
      headSha: OLD,
    });
    const once = buildComment({ key: "k", fragments: [], existingBody: existing, headSha: HEAD });
    const twice = buildComment({ key: "k", fragments: [], existingBody: once, headSha: HEAD });
    expect(once).toContain("Outdated: from `2222222`, not re-run on `1111111`.");
    expect(twice).toBe(once);
    expect(parseSections(twice)[0]!.content).not.toContain("Outdated");
  });

  it("shrinks details to fit the size limit", () => {
    const body = buildComment({
      key: "k",
      fragments: [fragment({ details: "x".repeat(10_000) })],
      maxLength: 2_000,
    });
    expect(body.length).toBeLessThanOrEqual(2_000);
    expect(body).toContain("truncated");
    expect(parseSections(body)).toHaveLength(1);
  });

  it("encodes ids so markers stay valid", () => {
    const body = buildComment({ key: "k", fragments: [fragment({ id: "lint --> py" })] });
    expect(parseSections(body)[0]!.id).toBe("lint --> py");
  });
});

describe("runs", () => {
  const RUN_URL = "https://example.test/run";
  const run = (overrides: Partial<Run> = {}): Run => ({
    workflow: "CI",
    id: 100,
    attempt: 1,
    state: "pending",
    ...overrides,
  });
  const build = (options: Partial<Parameters<typeof buildComment>[0]>) =>
    buildComment({ key: "k", fragments: [], headSha: HEAD, runUrl: RUN_URL, ...options });
  const report = (sha: string, id = "lint") => build({ fragments: [fragment({ id, sha })] });

  it("orders runs by id, then attempt", () => {
    expect(compareRuns(run({ id: 99, attempt: 3 }), run())).toBeLessThan(0);
    expect(compareRuns(run({ attempt: 2 }), run())).toBeGreaterThan(0);
    expect(compareRuns(run(), run({ state: "complete" }))).toBe(0);
  });

  it("shows a placeholder on a new PR", () => {
    const body = build({ run: run() });
    expect(body).toContain(
      `> :hourglass_flowing_sand: **Checks are running** for \`1111111\` · [View run](${RUN_URL})\n` +
        "> The report will appear here when they finish.",
    );
    expect(parseSections(body)).toEqual([]);
    expect(parseRuns(body)).toEqual([{ ...run(), notice: expect.stringContaining("running") }]);
  });

  it("keeps old sections under the notice and names their commit", () => {
    const body = build({ run: run(), existingBody: report(OLD) });
    expect(body).toContain("> The results below are from `2222222` and will be replaced.");
    expect(body.indexOf("Checks are running")).toBeLessThan(body.indexOf("### "));
    expect(parseSections(body)).toEqual(parseSections(report(OLD)));
  });

  it("names no commit when the sections come from this one or from several", () => {
    expect(build({ run: run(), existingBody: report(HEAD) })).toContain("from an earlier run and");
    const mixed = build({
      fragments: [fragment({ id: "a", sha: OLD }), fragment({ id: "b", sha: "3333333" })],
    });
    expect(build({ run: run(), existingBody: mixed })).toContain("from earlier runs and");
  });

  it("replaces the notice instead of adding another", () => {
    let body = report(OLD);
    for (const id of [100, 101, 102]) body = build({ run: run({ id }), existingBody: body });
    expect(body.match(/Checks are running/g)).toHaveLength(1);
    expect(parseRuns(body).map((r) => r.id)).toEqual([102]);
    expect(parseSections(body)).toHaveLength(1);
  });

  it("drops the notice with the results, and keeps the run", () => {
    const done = run({ state: "complete" });
    const body = build({
      run: done,
      fragments: [fragment()],
      existingBody: build({ run: run() }),
    });
    expect(body).not.toContain("Checks are running");
    expect(parseRuns(body)).toEqual([{ ...done, notice: "" }]);
    expect(parseSections(body)).toHaveLength(1);
  });

  it("says when a run was cancelled or had nothing to report", () => {
    const existingBody = build({ run: run(), existingBody: report(OLD) });
    const cancelled = build({ run: run({ state: "cancelled" }), existingBody });
    expect(cancelled).toContain("> :no_entry_sign: **Checks were cancelled** for `1111111`");
    expect(cancelled).toContain("> The results below are from `2222222`.");
    const empty = build({ run: run({ state: "empty" }), existingBody: build({ run: run() }) });
    expect(empty).toContain("> :information_source: **Nothing to report** for `1111111`");
    expect(empty).not.toContain("will appear here");
  });

  it("keeps the records of other workflows", () => {
    const other = build({ run: run({ workflow: "Docs --> site", id: 200 }) });
    const body = build({ run: run(), existingBody: other });
    expect(parseRuns(body).map((r) => [r.workflow, r.id])).toEqual([
      ["Docs --> site", 200],
      ["CI", 100],
    ]);
  });

  it("ignores a record inside a section, and finds none in older comments", () => {
    const fake = build({ run: run({ id: 999 }) });
    const body = build({ run: run(), fragments: [fragment({ details: fake })] });
    expect(parseRuns(body).map((r) => r.id)).toEqual([100]);
    expect(parseRuns(report(OLD))).toEqual([]);
  });
});
