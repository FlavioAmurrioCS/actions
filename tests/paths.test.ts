import { describe, expect, it } from "vite-plus/test";
import { safePath } from "../src/lib/paths.ts";

describe("safePath", () => {
  it("keeps paths inside the root", () => {
    expect(safePath("dist/")).toBe("dist");
    expect(safePath("./.changes/unreleased")).toBe(".changes/unreleased");
    expect(safePath(".github/x.yml")).toBe(".github/x.yml");
    expect(safePath(".gitignore")).toBe(".gitignore");
    for (const bad of ["/etc/passwd", "../x", "a/../../x", ".", ""]) {
      expect(() => safePath(bad), bad).toThrow("inside the repository");
    }
    expect(() => safePath("../x", "source")).toThrow("inside the source");
  });

  it("refuses .git at any depth and in any case", () => {
    for (const bad of [".git", ".git/config", ".GIT/hooks/pre-commit", "sub/.git/config"]) {
      expect(() => safePath(bad), bad).toThrow("can't be in .git");
    }
  });
});
