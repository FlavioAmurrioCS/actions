/**
 * The npm package's public API: create and read the fragments that
 * `sticky-comment` and `sticky-pr` render. Everything exported here follows
 * semver, so removing or changing an export is a major release.
 */
type Status = "success" | "failure" | "skipped" | "neutral";
interface FragmentItem {
  name: string;
  status: Status;
  note?: string;
}
/**
 * One report section, written by a producer action (such as `pre-commit`) and
 * rendered into the PR comment by `sticky-comment`. Producers supply data;
 * the renderer owns the layout.
 */
interface Fragment {
  version: 1;
  /** Section key: a later fragment with the same id replaces the section. */
  id: string;
  title: string;
  status: Status;
  /** Commit the result belongs to; sections from older commits are marked outdated. */
  sha?: string;
  /** One line under the title, such as counts. */
  summary?: string;
  items?: FragmentItem[];
  /** Label over the items, such as "2 failed tests". Defaults to "N checks". */
  itemsSummary?: string;
  /** Free-form markdown, shown collapsed. Truncated first when the comment is too long. */
  details?: string;
  /** Show `details` expanded, for content that is the point of the section, such as release notes. */
  detailsOpen?: boolean;
  runUrl?: string;
  /** Sections with an order come first, lowest first; sections without one follow, by id. */
  order?: number;
}
/** Reports for `sticky-comment`, such as lint results. */
export declare const REPORT_DIR = "pr-report";
/** Descriptions of file changes for `sticky-pr`, such as a release roll-up. */
export declare const CHANGES_DIR = "pr-changes";
/** `input` when set, such as an action's `fragment-dir` input, otherwise the default directory. */
export declare function fragmentDir(input?: string, name?: string): string;
export declare function writeFragment(dir: string, fragment: Fragment): Promise<string>;
export declare function parseFragment(text: string, source?: string): Fragment;
/**
 * Reads every `*.json` fragment in `dir` (recursively, to allow merged artifacts). For the same id,
 * a file nearer the top wins, so `writeFragment` to `dir` replaces one from an artifact's folder.
 */
export declare function readFragments(dir: string): Promise<Fragment[]>;
/** The commit the results describe: a PR's head, otherwise the pushed commit. */
export declare function headSha(): string | undefined;
export declare function runUrl(): string | undefined;
/** Fenced code block whose fence is longer than any backtick run in `text`. */
export declare function codeBlock(text: string, lang?: string): string;
/** Markdown for one fragment, without the hidden section markers. */
export declare function renderSection(fragment: Fragment, maxDetails?: number): string;
export type { Fragment, FragmentItem, Status };