import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { writeFragment } from "../src/lib/fragment.ts";
import { buildComment, commentMarker } from "../src/lib/render.ts";

const inputs = new Map<string, string>();
const summary = { addRaw: vi.fn(), write: vi.fn() };
summary.addRaw.mockReturnValue(summary);

vi.mock("@actions/core", () => ({
  getInput: vi.fn((name: string) => inputs.get(name) ?? ""),
  info: vi.fn(),
  notice: vi.fn(),
  setOutput: vi.fn(),
  setFailed: vi.fn(),
  summary,
}));

const octokit = {
  paginate: vi.fn(),
  rest: {
    issues: {
      listComments: Symbol("listComments"),
      createComment: vi.fn(async () => ({ data: { id: 1, html_url: "https://x/1" } })),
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
