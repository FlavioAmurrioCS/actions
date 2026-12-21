import { describe, expect, it } from "vite-plus/test";
import { demoteHeadings } from "../src/lib/changelog.ts";

describe("demoteHeadings", () => {
  it("adds one level to every heading", () => {
    expect(demoteHeadings("### Added\n\n- x\n\n### Fixed\n\n- y")).toBe(
      "#### Added\n\n- x\n\n#### Fixed\n\n- y",
    );
  });

  it("leaves code blocks, level-6 headings and non-headings alone", () => {
    const text = "```sh\n# a comment\n```\n###### deepest\n#hashtag\n~~~\n## in tilde fence\n~~~";
    expect(demoteHeadings(text)).toBe(text);
  });
});
