import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { buildPreCommitFragment, parsePreCommitOutput } from "../src/actions/pre-commit.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8");
const failure = fixture("pre-commit-failure.txt");
const prekFailure = fixture("prek-failure.txt");

const options = {
  id: "pre-commit",
  title: "pre-commit",
  command: "pre-commit run --all-files",
  sha: "0123456789abcdef",
};

describe("parsePreCommitOutput", () => {
  const run = parsePreCommitOutput(failure);

  it("reads every hook with its id and status", () => {
    expect(run.hooks.map((h) => [h.id, h.status])).toEqual([
      ["always-pass", "success"],
      ["fail-loud", "failure"],
      ["fix-eof", "failure"],
      ["only-py", "skipped"],
    ]);
  });

  it("captures exit codes, modified files, skip reasons and output", () => {
    const [, loud, eof, py] = run.hooks;
    expect(loud).toMatchObject({ exitCode: 3, output: "boom - bad thing\nsecond line" });
    expect(eof).toMatchObject({ modifiedFiles: true, output: "" });
    expect(py).toMatchObject({ name: "only python", reason: "no files to check" });
  });

  it("captures the diff and drops pre-commit's hint lines", () => {
    expect(run.diff).toMatch(/^diff --git a\/\.pre-commit-config\.yaml/);
    expect(run.diff).toContain("+hello");
    expect(run.other).toBe("");
  });

  it("parses prek output the same way", () => {
    const prek = parsePreCommitOutput(prekFailure);
    expect(prek.hooks.map((h) => [h.id ?? h.name, h.status])).toEqual([
      ["always-pass", "success"],
      ["fail-loud", "failure"],
      ["fix-eof", "failure"],
      // prek prints no id for skipped hooks, so the display name stands in.
      ["only python", "skipped"],
    ]);
    // prek indents hook output by two spaces.
    expect(prek.hooks[1]!.output).toBe("boom - bad thing\nsecond line");
    expect(prek.diff).toMatch(/^diff --git a\/a\.txt/);
    expect(prek.other).toBe("");
  });

  it("keeps unparsed output such as config errors", () => {
    const error = parsePreCommitOutput("An error has occurred: InvalidConfigError:\nbad yaml\n");
    expect(error.hooks).toEqual([]);
    expect(error.other).toContain("InvalidConfigError");
  });
});

describe("buildPreCommitFragment", () => {
  it("summarises a failed run", () => {
    const fragment = buildPreCommitFragment(parsePreCommitOutput(failure), {
      ...options,
      exitCode: 1,
    });
    expect(fragment).toMatchObject({
      version: 1,
      id: "pre-commit",
      status: "failure",
      sha: options.sha,
      summary: "1 passed · 2 failed · 1 skipped",
    });
    expect(fragment.items).toEqual([
      { name: "always-pass", status: "success", note: undefined },
      { name: "fail-loud", status: "failure", note: "exit code 3" },
      { name: "fix-eof", status: "failure", note: "modified files" },
      { name: "only-py", status: "skipped", note: "no files to check" },
    ]);
    expect(fragment.details).toContain("#### `fail-loud`");
    expect(fragment.details).toContain("```diff\ndiff --git");
    expect(fragment.details).toContain("Reproduce locally: `pre-commit run --all-files`");
  });

  it("has no details for a clean run", () => {
    const fragment = buildPreCommitFragment(
      parsePreCommitOutput("ok......Passed\n- hook id: ok\n- duration: 0s\n"),
      { ...options, exitCode: 0 },
    );
    expect(fragment.status).toBe("success");
    expect(fragment.summary).toBe("1 passed · 0 failed · 0 skipped");
    expect(fragment.details).toBeUndefined();
  });

  it("falls back to the exit code and raw output when nothing parses", () => {
    const fragment = buildPreCommitFragment(parsePreCommitOutput("An error has occurred: X\n"), {
      ...options,
      exitCode: 1,
    });
    expect(fragment.summary).toBe("exit code 1");
    expect(fragment.details).toContain("#### Other output");
  });
});
