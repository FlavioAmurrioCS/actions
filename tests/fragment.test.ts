import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  fragmentFileName,
  parseFragment,
  readFragments,
  writeFragment,
  type Fragment,
} from "../src/lib/fragment.ts";

const base: Fragment = { version: 1, id: "lint", title: "Lint", status: "success" };

describe("fragments", () => {
  it("round-trips through a directory, including nested artifact folders", async () => {
    const dir = await mkdtemp(join(tmpdir(), "fragments-"));
    await writeFragment(dir, base);
    await mkdir(join(dir, "artifact-a"));
    await writeFile(
      join(dir, "artifact-a", "tests.json"),
      JSON.stringify({ ...base, id: "tests", title: "Tests" }),
    );
    const ids = (await readFragments(dir)).map((f) => f.id).sort();
    expect(ids).toEqual(["lint", "tests"]);
  });

  it("returns nothing for a missing directory", async () => {
    expect(await readFragments(join(tmpdir(), "does-not-exist-pr-report"))).toEqual([]);
  });

  it("makes ids safe as file names", () => {
    expect(fragmentFileName("py / 3.13")).toBe("py_3.13.json");
  });

  it("rejects invalid fragments", () => {
    expect(() => parseFragment("[]")).toThrow(/missing "id"|not a JSON object|version/);
    expect(() => parseFragment(JSON.stringify({ ...base, version: 2 }))).toThrow(/version 2/);
    expect(() => parseFragment(JSON.stringify({ ...base, status: "ok" }))).toThrow(/status/);
  });
});
