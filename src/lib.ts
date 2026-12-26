/**
 * The npm package's public API: create and read the fragments that
 * `sticky-comment` and `sticky-pr` render. Everything exported here follows
 * semver, so removing or changing an export is a major release.
 */
export {
  CHANGES_DIR,
  fragmentDir,
  parseFragment,
  readFragments,
  REPORT_DIR,
  writeFragment,
  type Fragment,
  type FragmentItem,
  type Status,
} from "./lib/fragment.ts";
export { codeBlock, headSha, runUrl } from "./lib/github-env.ts";
export { renderSection } from "./lib/render.ts";
