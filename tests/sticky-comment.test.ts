import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { writeFragment } from "../src/lib/fragment.ts";
import { buildComment, commentMarker, parseRuns, type Run } from "../src/lib/render.ts";

const inputs = new Map<string, string>();
const summary = { addRaw: vi.fn(), write: vi.fn() };
summary.addRaw.mockReturnValue(summary);

vi.mock("@actions/core", () => ({
  getInput: vi.fn((name: string) => inputs.get(name) ?? ""),
  info: vi.fn(),
  notice: vi.fn(),
  warning: vi.fn(),
  setOutput: vi.fn(),
  setFailed: vi.fn(),
  summary,
}));

const octokit = {
  paginate: vi.fn(),
  rest: {
    issues: {
      listComments: Symbol("listComments"),
      createComment: vi.fn(async (_params: { body: string }) => ({
        data: { id: 1, html_url: "https://x/1" },
      })),
      updateComment: vi.fn(async (_params: { comment_id: number; body: string }) => ({
        data: { id: 7, html_url: "https://x/7" },
      })),
      deleteComment: vi.fn(),
    },
  },
};
const context = {
  repo: { owner: "o", repo: "r" },
  sha: "merge-sha",
  workflow: "CI",
  runId: 100,
  runAttempt: 1,
  payload: {} as Record<string, unknown>,
};

vi.mock("@actions/github", () => ({ context, getOctokit: vi.fn(() => octokit) }));

const core = await import("@actions/core");
const { main } = await import("../src/actions/sticky-comment.ts");

const pr = (headRepo = "o/r") => ({
  number: 5,
  head: { sha: "head-sha", repo: { full_name: headRepo } },
});

beforeEach(async () => {
  vi.clearAllMocks();
  inputs.clear();
  const dir = await mkdtemp(join(tmpdir(), "sticky-"));
  inputs.set("fragment-dir", dir);
  inputs.set("github-token", "token");
  await writeFragment(dir, {
    version: 1,
    id: "pre-commit",
    title: "pre-commit",
    status: "success",
    sha: "head-sha",
  });
  context.payload = { pull_request: pr() };
  context.runAttempt = 1;
  octokit.paginate.mockResolvedValue([]);
});

describe("sticky-comment", () => {
  it("creates the comment and writes the job summary", async () => {
    await main();
    expect(summary.addRaw).toHaveBeenCalledWith(expect.stringContaining("pre-commit"));
    expect(octokit.rest.issues.createComment).toHaveBeenCalledWith(
      expect.objectContaining({
        issue_number: 5,
        body: expect.stringMatching(/^<!-- pr-report:pr-report -->/),
      }),
    );
    expect(core.setOutput).toHaveBeenCalledWith("comment-url", "https://x/1");
  });

  it("edits the existing comment, keeps its other sections and deletes duplicates", async () => {
    const existing = buildComment({
      key: "pr-report",
      headSha: "old-sha",
      fragments: [{ version: 1, id: "tests", title: "tests", status: "failure", sha: "old-sha" }],
    });
    octokit.paginate.mockResolvedValue([
      { id: 3, body: "unrelated" },
      { id: 7, body: existing },
      { id: 9, body: `${commentMarker("pr-report")}\nduplicate` },
    ]);
    await main();
    expect(octokit.rest.issues.createComment).not.toHaveBeenCalled();
    const { body } = octokit.rest.issues.updateComment.mock.calls[0]![0];
    expect(body).toContain(":x: tests");
    expect(body).toContain("Outdated: from `old-sha`");
    expect(body).toContain(":white_check_mark: pre-commit");
    expect(octokit.rest.issues.deleteComment).toHaveBeenCalledWith({
      owner: "o",
      repo: "r",
      comment_id: 9,
    });
  });

  it("only writes the summary outside pull requests", async () => {
    context.payload = {};
    await main();
    expect(summary.write).toHaveBeenCalled();
    expect(octokit.paginate).not.toHaveBeenCalled();
  });

  it("skips the comment for fork PRs", async () => {
    context.payload = { pull_request: pr("someone/fork") };
    await main();
    expect(core.notice).toHaveBeenCalledWith(expect.stringContaining("someone/fork"));
    expect(octokit.paginate).not.toHaveBeenCalled();
  });

  it("does nothing without fragments", async () => {
    inputs.set("fragment-dir", join(tmpdir(), "no-fragments-here"));
    await main();
    expect(summary.write).not.toHaveBeenCalled();
    expect(core.notice).toHaveBeenCalledWith(expect.stringContaining("No report fragments"));
  });
});

describe("state", () => {
  const { createComment, updateComment } = octokit.rest.issues;
  const run = (overrides: Partial<Run> = {}): Run => ({
    workflow: "CI",
    id: 100,
    attempt: 1,
    state: "pending",
    ...overrides,
  });
  /** The PR's comment, last written by `last`, with a section from an older commit. */
  const existing = (last?: Run) => {
    const body = buildComment({
      key: "pr-report",
      headSha: "old-sha",
      fragments: [{ version: 1, id: "tests", title: "tests", status: "failure", sha: "old-sha" }],
      run: last,
    });
    octokit.paginate.mockResolvedValue([{ id: 7, body }]);
  };
  const noFragments = () => inputs.set("fragment-dir", join(tmpdir(), "no-fragments-here"));
  const updated = () => updateComment.mock.calls[0]![0].body;
  const expectUntouched = () => {
    expect(createComment).not.toHaveBeenCalled();
    expect(updateComment).not.toHaveBeenCalled();
  };

  it("rejects an unknown state", async () => {
    inputs.set("state", "running");
    await expect(main()).rejects.toThrow('Invalid state "running"');
  });

  describe("pending", () => {
    beforeEach(() => void inputs.set("state", "pending"));

    it("creates a placeholder, without the fragments or a job summary", async () => {
      await main();
      const { body } = createComment.mock.calls[0]![0];
      expect(body).toContain("Checks are running");
      expect(body).not.toContain("pre-commit");
      expect(summary.write).not.toHaveBeenCalled();
      expect(core.setOutput).toHaveBeenCalledWith("comment-id", "1");
    });

    it.each([
      ["a comment from v1.7.0", undefined],
      ["an older run", run({ id: 99, attempt: 4, state: "complete" })],
      ["an older attempt", run({ id: 100, attempt: 1, state: "cancelled" })],
      ["another workflow's newer run", run({ workflow: "Docs", id: 500 })],
    ])("puts the notice above the results of %s", async (_name, last) => {
      context.runAttempt = 2;
      existing(last);
      await main();
      expect(updated()).toContain("Checks are running");
      expect(updated()).toContain(":x: tests");
      expect(parseRuns(updated())).toContainEqual(expect.objectContaining(run({ attempt: 2 })));
    });

    it.each([
      ["a newer run", run({ id: 101 })],
      ["a newer attempt", run({ attempt: 2 })],
      ["this attempt's results", run({ state: "complete" })],
    ])("leaves %s alone", async (_name, last) => {
      existing(last);
      await main();
      expectUntouched();
    });

    it.each([
      ["outside pull requests", {}],
      ["for fork PRs", { pull_request: pr("someone/fork") }],
    ])("does nothing %s", async (_name, payload) => {
      context.payload = payload;
      await main();
      expect(octokit.paginate).not.toHaveBeenCalled();
    });

    it("only warns when posting fails", async () => {
      createComment.mockRejectedValueOnce(new Error("Resource not accessible"));
      await main();
      expect(core.warning).toHaveBeenCalledWith(expect.stringContaining("not accessible"));
    });
  });

  describe("cancelled", () => {
    beforeEach(() => void inputs.set("state", "cancelled"));

    it("changes this run's notice and keeps the old results", async () => {
      existing(run());
      await main();
      expect(updated()).toContain("Checks were cancelled");
      expect(updated()).not.toContain("Checks are running");
      expect(updated()).toContain(":x: tests");
    });

    it.each([
      ["a newer run's notice", run({ id: 101 })],
      ["a newer attempt's notice", run({ attempt: 2 })],
      ["an older run's notice", run({ id: 99 })],
      ["this run's results", run({ state: "complete" })],
      ["a comment from v1.7.0", undefined],
    ])("leaves %s alone", async (_name, last) => {
      existing(last);
      await main();
      expectUntouched();
    });

    it("doesn't create a comment", async () => {
      await main();
      expectUntouched();
    });
  });

  describe("complete", () => {
    it.each([run(), run({ id: 99 }), run({ state: "cancelled" })])(
      "replaces the notice of run $id ($state) with the results",
      async (last) => {
        existing(last);
        await main();
        expect(updated()).not.toMatch(/Checks (are|were)/);
        expect(updated()).toContain(":white_check_mark: pre-commit");
      },
    );

    it.each([run({ id: 101 }), run({ attempt: 2, state: "complete" })])(
      "leaves newer run $id attempt $attempt alone, but writes the summary",
      async (last) => {
        existing(last);
        await main();
        expectUntouched();
        expect(summary.write).toHaveBeenCalled();
      },
    );

    it("fails when the report can't be posted", async () => {
      octokit.paginate.mockRejectedValueOnce(new Error("Resource not accessible"));
      await expect(main()).rejects.toThrow("not accessible");
    });

    it("without fragments, replaces the notice of this run", async () => {
      noFragments();
      existing(run());
      await main();
      expect(updated()).toContain("Nothing to report");
      expect(updated()).not.toContain("Checks are running");
    });

    it.each([
      ["a newer run's notice", run({ id: 101 })],
      ["results without a notice", run({ id: 99, state: "complete" })],
      ["a comment from v1.7.0", undefined],
    ])("without fragments, leaves %s alone", async (_name, last) => {
      noFragments();
      existing(last);
      await main();
      expectUntouched();
    });

    it("without fragments, creates nothing and only warns when the API fails", async () => {
      noFragments();
      await main();
      expectUntouched();
      octokit.paginate.mockRejectedValueOnce(new Error("Resource not accessible"));
      await main();
      expect(core.warning).toHaveBeenCalledWith(expect.stringContaining("not accessible"));
    });
  });
});
