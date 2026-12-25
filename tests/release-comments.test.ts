import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const inputs = new Map<string, string>();
const outputs = new Map<string, string>();
vi.mock("@actions/core", () => ({
  getInput: vi.fn((name: string) => inputs.get(name) ?? ""),
  getBooleanInput: vi.fn((name: string) => inputs.get(name) === "true"),
  setOutput: vi.fn((name: string, value: string) => outputs.set(name, value)),
  info: vi.fn(),
  notice: vi.fn(),
}));

// A fake GitHub: tags, the commits between two tags, PRs and issue comments.
interface FakePr {
  merged?: boolean;
  mergeSha?: string;
  closes?: { number: number; state?: string; repo?: string }[];
  files?: { filename: string; status: string }[];
}
let tags: string[] = [];
let range: { sha: string; message: string }[] = [];
let prs = new Map<number, FakePr>();
let comments = new Map<number, { body: string; user: { type: string } }[]>();

const repos = {
  listTags: vi.fn(),
  compareCommitsWithBasehead: vi.fn(async ({ page }: { basehead: string; page: number }) => {
    const commits = range
      .slice((page - 1) * 100, page * 100)
      .map((c) => ({ sha: c.sha, commit: { message: c.message } }));
    return { data: { commits, total_commits: range.length } };
  }),
};
const pulls = { listFiles: vi.fn() };
const issues = {
  listComments: vi.fn(),
  createComment: vi.fn(async (_p: { issue_number: number; body: string }) => ({})),
};
const paginate = vi.fn(async (fn: unknown, params: Record<string, number>) => {
  if (fn === repos.listTags) return tags.map((name) => ({ name }));
  if (fn === pulls.listFiles) return prs.get(params.pull_number!)?.files ?? [];
  if (fn === issues.listComments) return comments.get(params.issue_number!) ?? [];
  throw new Error("unexpected paginate call");
});
const graphql = vi.fn(async (_query: string, { number }: { number: number }) => {
  const pr = prs.get(number);
  // GitHub answers a number that isn't a PR with a NOT_FOUND error.
  if (!pr) throw Object.assign(new Error("Could not resolve"), { errors: [{ type: "NOT_FOUND" }] });
  return {
    repository: {
      pullRequest: {
        merged: pr.merged ?? true,
        mergeCommit: pr.mergeSha ? { oid: pr.mergeSha } : null,
        closingIssuesReferences: {
          nodes: (pr.closes ?? []).map((i) => ({
            number: i.number,
            state: i.state ?? "CLOSED",
            repository: { nameWithOwner: i.repo ?? "o/r" },
          })),
        },
      },
    },
  };
});
vi.mock("@actions/github", () => ({
  context: { repo: { owner: "o", repo: "r" } },
  getOctokit: vi.fn(() => ({ rest: { repos, pulls, issues }, paginate, graphql })),
}));

const { main, previousTag, prNumbers, listPrs, commentBody } =
  await import("../src/actions/release-comments.ts");

/** A merged PR whose squash commit is in the range. */
function shipped(number: number, pr: FakePr = {}): void {
  const sha = `sha${number}`;
  range.push({ sha, message: `Change ${number} (#${number})\n\nBody` });
  prs.set(number, { mergeSha: sha, ...pr });
}
const entry = [{ filename: ".changes/unreleased/Added-1.yaml", status: "added" }];
const posted = () =>
  issues.createComment.mock.calls.map(([p]) => [p.issue_number, p.body] as const);

beforeEach(() => {
  vi.clearAllMocks();
  inputs.clear();
  outputs.clear();
  tags = ["v1", "v1.4.1", "v1.4.0", "v1.3.0"];
  range = [];
  prs = new Map();
  comments = new Map();
  delete process.env.GITHUB_SERVER_URL;
  inputs.set("version", "v1.5.0");
  inputs.set("token", "t");
  inputs.set("require-changelog-entry", "true");
  inputs.set("dry-run", "false");
});

describe("previousTag", () => {
  it("takes the highest vX.Y.Z tag below the version", () => {
    expect(previousTag(["v1", "v1.10.0", "v1.9.3", "v2.0.0", "v1.2.0", "x"], "v2.0.0")).toBe(
      "v1.10.0",
    );
  });

  it("is undefined before the first release", () => {
    expect(previousTag(["v1", "v1.0.0"], "v1.0.0")).toBeUndefined();
  });
});

describe("prNumbers", () => {
  it("reads squash and merge subjects, once each", () => {
    expect(
      prNumbers([
        "Fix it (#12)\n\nCloses #3",
        "Merge pull request #9 from o/branch",
        "chore: no number",
        "Revert (#12)",
        "Mentions (#5) mid-subject",
      ]),
    ).toEqual([9, 12]);
  });
});

describe("listPrs", () => {
  it("joins with commas and and", () => {
    expect([listPrs([1]), listPrs([1, 2]), listPrs([1, 2, 3])]).toEqual([
      "#1",
      "#1 and #2",
      "#1, #2 and #3",
    ]);
  });
});

describe("commentBody", () => {
  it("starts with the marker and adds the footer as its own paragraph", () => {
    expect(
      commentBody({
        key: "k",
        version: "v1.5.0",
        releaseUrl: "https://x/releases/tag/v1.5.0",
        prs: [3],
        footer: " Update the pin. ",
      }),
    ).toBe(
      "<!-- k:v1.5.0 -->\nReleased in [v1.5.0](https://x/releases/tag/v1.5.0) by #3.\n\nUpdate the pin.",
    );
  });
});

describe("release-comments", () => {
  it("comments on the closed issues of merged PRs with an entry", async () => {
    shipped(10, { closes: [{ number: 4 }], files: entry });
    await main();

    expect(repos.compareCommitsWithBasehead).toHaveBeenCalledWith(
      expect.objectContaining({ basehead: "v1.4.1...v1.5.0" }),
    );
    expect(posted()).toEqual([
      [
        4,
        "<!-- release-comments:v1.5.0 -->\nReleased in [v1.5.0](https://github.com/o/r/releases/tag/v1.5.0) by #10.",
      ],
    ]);
    expect(outputs.get("issues")).toBe("4");
  });

  it("skips PRs without an entry unless require-changelog-entry is false", async () => {
    shipped(10, {
      closes: [{ number: 4 }],
      files: [{ filename: "ci.yml", status: "modified" }],
    });
    // Removing a fragment, as the release PR does, isn't adding an entry.
    shipped(11, {
      closes: [{ number: 5 }],
      files: [{ filename: ".changes/unreleased/Fixed-1.yaml", status: "removed" }],
    });
    await main();
    expect(posted()).toEqual([]);
    expect(outputs.get("issues")).toBe("");

    inputs.set("require-changelog-entry", "false");
    await main();
    expect(posted().map(([n]) => n)).toEqual([4, 5]);
    // Only the first run read the PRs' files.
    expect(paginate.mock.calls.filter(([fn]) => fn === pulls.listFiles)).toHaveLength(2);
  });

  it("names every PR in the release that closes an issue", async () => {
    shipped(10, { closes: [{ number: 4 }], files: entry });
    shipped(11, { closes: [{ number: 4 }], files: entry });
    await main();
    expect(posted()).toEqual([[4, expect.stringContaining("by #10 and #11.")]]);
  });

  it("skips open issues, other repositories and PRs that aren't merged in the range", async () => {
    shipped(10, {
      closes: [
        { number: 4, state: "OPEN" },
        { number: 5, repo: "o/other" },
      ],
      files: entry,
    });
    shipped(11, { merged: false, closes: [{ number: 6 }], files: entry });
    // The subject names #12, but its merge commit isn't in the range.
    range.push({ sha: "unrelated", message: "Something (#12)" });
    prs.set(12, { mergeSha: "elsewhere", closes: [{ number: 7 }], files: entry });
    // #13 isn't a PR at all.
    range.push({ sha: "x", message: "Issue reference (#13)" });
    await main();
    expect(posted()).toEqual([]);
  });

  it("doesn't comment twice when a bot already left the marker", async () => {
    shipped(10, { closes: [{ number: 4 }, { number: 5 }], files: entry });
    comments.set(4, [
      { body: "<!-- release-comments:v1.5.0 -->\nReleased…", user: { type: "Bot" } },
    ]);
    // A person quoting the marker doesn't count.
    comments.set(5, [{ body: "<!-- release-comments:v1.5.0 -->", user: { type: "User" } }]);
    await main();
    expect(posted().map(([n]) => n)).toEqual([5]);
  });

  it("posts nothing in a dry run, but lists the issues", async () => {
    inputs.set("dry-run", "true");
    shipped(10, { closes: [{ number: 4 }], files: entry });
    await main();
    expect(issues.createComment).not.toHaveBeenCalled();
    expect(outputs.get("issues")).toBe("4");
  });

  it("uses previous-version and the server URL when they're set", async () => {
    inputs.set("previous-version", "v1.3.0");
    process.env.GITHUB_SERVER_URL = "https://ghe.example";
    shipped(10, { closes: [{ number: 4 }], files: entry });
    await main();
    expect(paginate).not.toHaveBeenCalledWith(repos.listTags, expect.anything());
    expect(repos.compareCommitsWithBasehead).toHaveBeenCalledWith(
      expect.objectContaining({ basehead: "v1.3.0...v1.5.0" }),
    );
    expect(posted()[0]![1]).toContain("(https://ghe.example/o/r/releases/tag/v1.5.0)");
  });

  it("does nothing before the first release", async () => {
    tags = ["v1.0.0"];
    inputs.set("version", "v1.0.0");
    await main();
    expect(repos.compareCommitsWithBasehead).not.toHaveBeenCalled();
    expect(outputs.get("issues")).toBe("");
  });

  it("pages through a long range", async () => {
    for (let n = 1; n <= 150; n++) range.push({ sha: `s${n}`, message: `c${n}` });
    shipped(200, { closes: [{ number: 4 }], files: entry });
    await main();
    expect(repos.compareCommitsWithBasehead).toHaveBeenCalledTimes(2);
    expect(posted().map(([n]) => n)).toEqual([4]);
  });

  it("fails on other GraphQL errors", async () => {
    shipped(10, { closes: [{ number: 4 }], files: entry });
    graphql.mockRejectedValueOnce(
      Object.assign(new Error("rate limited"), { errors: [{ type: "RATE_LIMITED" }] }),
    );
    await expect(main()).rejects.toThrow("rate limited");
  });

  it("refuses a version that isn't vX.Y.Z", async () => {
    inputs.set("version", "v1");
    await expect(main()).rejects.toThrow('version must look like vX.Y.Z, got "v1"');
  });
});
