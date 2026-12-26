import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import pkg from "../package.json" with { type: "json" };
import * as actions from "../src/index.ts";
import * as lib from "../src/lib.ts";

describe("npm package API", () => {
  it("exports exactly the public names", () => {
    // Removing or renaming one breaks the package's users: that's a major release.
    expect(Object.keys(lib).sort()).toEqual([
      "CHANGES_DIR",
      "REPORT_DIR",
      "codeBlock",
      "fragmentDir",
      "headSha",
      "parseFragment",
      "readFragments",
      "renderSection",
      "runUrl",
      "writeFragment",
    ]);
  });

  it("exports exactly the public names from /run", () => {
    expect(Object.keys(actions).sort()).toEqual(["actionNames", "run"]);
  });

  it("points package.json at built files", () => {
    const { ".": library, "./run": run } = pkg.exports;
    for (const file of [...Object.values(library), ...Object.values(run)]) {
      expect(existsSync(join(import.meta.dirname, "..", file)), file).toBe(true);
    }
  });

  it("changes a fragment between two steps", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lib-"));
    await lib.writeFragment(dir, { version: 1, id: "tests", title: "Tests", status: "failure" });
    for (const fragment of await lib.readFragments(dir)) {
      await lib.writeFragment(dir, { ...fragment, title: `Team A: ${fragment.title}` });
    }
    const [changed, ...rest] = await lib.readFragments(dir);
    expect(rest).toEqual([]);
    expect(lib.renderSection(changed!)).toContain("### :x: Team A: Tests");
  });

  it("changes a fragment that came from another job's artifact", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lib-"));
    // download-artifact puts each artifact in a folder of its own name, which sorts after "coverage".
    await lib.writeFragment(join(dir, "pr-report-tests"), {
      version: 1,
      id: "coverage",
      title: "Coverage",
      status: "success",
    });
    for (const fragment of await lib.readFragments(dir)) {
      await lib.writeFragment(dir, { ...fragment, title: "Changed" });
    }
    expect((await lib.readFragments(dir)).map((f) => f.title)).toEqual(["Changed"]);
  });

  it("uses the default folder without an input", () => {
    expect(lib.fragmentDir()).toBe(lib.fragmentDir(""));
    expect(lib.fragmentDir("custom")).toBe("custom");
  });
});
