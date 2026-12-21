import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

/** Tags on the fake remote: name -> sha. */
const tags = new Map<string, string>();
const notFound = Object.assign(new Error("Not Found"), { status: 404 });
const git = {
  getRef: vi.fn(async ({ ref }: { ref: string }) => {
    const sha = tags.get(ref.replace(/^tags\//, ""));
    if (!sha) throw notFound;
    return { data: { object: { sha } } };
  }),
  createRef: vi.fn(async ({ ref, sha }: { ref: string; sha: string }) => {
    tags.set(ref.replace(/^refs\/tags\//, ""), sha);
  }),
  updateRef: vi.fn(async ({ ref, sha }: { ref: string; sha: string; force: boolean }) => {
    tags.set(ref.replace(/^tags\//, ""), sha);
  }),
};
const repos = {
  createRelease: vi.fn(
    async (_p: { tag_name: string; body?: string; generate_release_notes: boolean }) => ({
      data: { html_url: "https://x/releases/v1.2.3" },
    }),
  ),
};
vi.mock("@actions/github", () => ({
  context: { repo: { owner: "o", repo: "r" }, sha: "new-sha" },
  getOctokit: vi.fn(() => ({ rest: { git, repos } })),
}));

const { main } = await import("../src/actions/release.ts");
const { stripHeading } = await import("../src/lib/changelog.ts");

beforeEach(() => {
  vi.clearAllMocks();
  inputs.clear();
  outputs.clear();
  tags.clear();
  inputs.set("version", "v1.2.3");
  inputs.set("token", "t");
});

describe("release", () => {
  it("leaves the major tag alone by default", () => {
    // The runner fills in defaults from action.yml, so check the default there.
    const actionYml = readFileSync(new URL("../release/action.yml", import.meta.url), "utf8");
    expect(actionYml).toMatch(/move-major:\n(?: {4}.*\n)*? {4}default: "false"/);
  });

  it("tags the commit, creates the major tag and releases with the notes", async () => {
    inputs.set("move-major", "true");
    const notes = join(mkdtempSync(join(tmpdir(), "release-")), "v1.2.3.md");
    writeFileSync(notes, "## v1.2.3 - 2026-12-21\n\n### Fixed\n\n- A bug.\n");
    inputs.set("notes-file", notes);
    await main();

    expect(tags).toEqual(
      new Map([
        ["v1.2.3", "new-sha"],
        ["v1", "new-sha"],
      ]),
    );
    expect(repos.createRelease).toHaveBeenCalledWith(
      expect.objectContaining({
        tag_name: "v1.2.3",
        body: "### Fixed\n\n- A bug.",
        generate_release_notes: false,
      }),
    );
    expect(outputs.get("released")).toBe("true");
  });

  it("force-moves existing major and minor tags", async () => {
    inputs.set("move-major", "true");
    tags.set("v1", "old-sha");
    tags.set("v1.2", "old-sha");
    inputs.set("move-minor", "true");
    await main();
    expect(git.updateRef).toHaveBeenCalledWith(
      expect.objectContaining({ ref: "tags/v1", sha: "new-sha", force: true }),
    );
    expect(tags.get("v1.2")).toBe("new-sha");
  });

  it("generates notes without a notes file and leaves vX alone when move-major is off", async () => {
    inputs.set("move-major", "false");
    await main();
    expect(tags.has("v1")).toBe(false);
    expect(repos.createRelease).toHaveBeenCalledWith(
      expect.objectContaining({ body: undefined, generate_release_notes: true }),
    );
  });

  it("does nothing when the version is already tagged, even with move-major on", async () => {
    inputs.set("move-major", "true");
    tags.set("v1.2.3", "old-sha");
    tags.set("v1", "old-sha");
    await main();
    expect(outputs.get("released")).toBe("false");
    expect(tags.get("v1")).toBe("old-sha");
    expect(repos.createRelease).not.toHaveBeenCalled();
  });

  it("rejects a malformed version", async () => {
    inputs.set("version", "1.2.3");
    await expect(main()).rejects.toThrow(/vX\.Y\.Z/);
  });
});

describe("stripHeading", () => {
  it("drops changie's version heading", () => {
    expect(stripHeading("## v1.0.0 - 2026-12-21\n\n### Added\n\n- x\n")).toBe("### Added\n\n- x");
  });
});
