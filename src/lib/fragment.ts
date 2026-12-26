import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

export type Status = "success" | "failure" | "skipped" | "neutral";

export interface FragmentItem {
  name: string;
  status: Status;
  note?: string;
}

/**
 * One report section, written by a producer action (such as `pre-commit`) and
 * rendered into the PR comment by `sticky-comment`. Producers supply data;
 * the renderer owns the layout.
 */
export interface Fragment {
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

const STATUSES: ReadonlySet<string> = new Set(["success", "failure", "skipped", "neutral"]);

/** Reports for `sticky-comment`, such as lint results. */
export const REPORT_DIR = "pr-report";
/** Descriptions of file changes for `sticky-pr`, such as a release roll-up. */
export const CHANGES_DIR = "pr-changes";

/** Directory shared by producers and their consumer within one job. */
export function defaultFragmentDir(name = REPORT_DIR): string {
  return join(process.env.RUNNER_TEMP || tmpdir(), name);
}

/** `input` when set, such as an action's `fragment-dir` input, otherwise the default directory. */
export function fragmentDir(input = "", name = REPORT_DIR): string {
  return input.trim() || defaultFragmentDir(name);
}

/** File-name safe form of a fragment id. */
export function fragmentFileName(id: string): string {
  return `${id.replace(/[^\w.-]+/g, "_")}.json`;
}

export async function writeFragment(dir: string, fragment: Fragment): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = join(dir, fragmentFileName(fragment.id));
  await writeFile(file, `${JSON.stringify(fragment, null, 2)}\n`);
  return file;
}

export function parseFragment(text: string, source = "fragment"): Fragment {
  const data: unknown = JSON.parse(text);
  if (typeof data !== "object" || data === null) {
    throw new Error(`${source}: not a JSON object`);
  }
  const f = data as Record<string, unknown>;
  if (f.version !== 1) throw new Error(`${source}: unsupported version ${String(f.version)}`);
  if (typeof f.id !== "string" || !f.id) throw new Error(`${source}: missing "id"`);
  if (typeof f.title !== "string") throw new Error(`${source}: missing "title"`);
  if (typeof f.status !== "string" || !STATUSES.has(f.status)) {
    throw new Error(`${source}: invalid "status" ${String(f.status)}`);
  }
  return data as Fragment;
}

/** Deepest path first, then by name. */
function byDepth(a: string, b: string): number {
  return b.split(sep).length - a.split(sep).length || (a < b ? -1 : 1);
}

/**
 * Reads every `*.json` fragment in `dir` (recursively, to allow merged artifacts). For the same id,
 * a file nearer the top wins, so `writeFragment` to `dir` replaces one from an artifact's folder.
 */
export async function readFragments(dir: string): Promise<Fragment[]> {
  let entries: string[];
  try {
    entries = await readdir(dir, { recursive: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const byId = new Map<string, Fragment>();
  for (const entry of entries.filter((e) => e.endsWith(".json")).sort(byDepth)) {
    const file = join(dir, entry);
    const fragment = parseFragment(await readFile(file, "utf8"), file);
    byId.set(fragment.id, fragment);
  }
  return [...byId.values()];
}
