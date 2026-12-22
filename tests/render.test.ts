import { describe, expect, it } from "vite-plus/test";
import type { Fragment } from "../src/lib/fragment.ts";
import {
  buildComment,
  commentMarker,
  parseSections,
  renderSection,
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
