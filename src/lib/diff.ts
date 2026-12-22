import { getExecOutput } from "@actions/exec";

export interface ChangedLines {
  /** The ref the changes are compared with, such as `origin/main`. */
  base: string;
  /** Added or modified lines per file, by path from the repository root. */
  files: Map<string, Set<number>>;
}

async function tryGit(args: string[]): Promise<string | undefined> {
  const result = await getExecOutput("git", args, { silent: true, ignoreReturnCode: true });
  return result.exitCode === 0 ? result.stdout : undefined;
}

/** The repository root, or undefined outside a git repository. */
export async function repoRoot(): Promise<string | undefined> {
  return (await tryGit(["rev-parse", "--show-toplevel"]))?.trim() || undefined;
}

/** Bases to try: a pull request's target branch first, then the remote's default branch. */
export function defaultBases(): string[] {
  const target = process.env.GITHUB_BASE_REF;
  return [...(target ? [`origin/${target}`] : []), "origin/HEAD", "origin/main", "origin/master"];
}

/** Lines that `git diff --unified=0` adds, per file. Deleted files have none. */
export function parseDiff(diff: string): Map<string, Set<number>> {
  const files = new Map<string, Set<number>>();
  let current: Set<number> | undefined;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      const path = line.slice(4);
      current = undefined;
      if (path.startsWith("b/")) {
        current = new Set();
        files.set(path.slice(2), current);
      }
      continue;
    }
    const hunk = line.match(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/);
    if (hunk && current) {
      const start = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      for (let n = start; n < start + count; n++) current.add(n);
    }
  }
  return files;
}

/**
 * Lines changed since the merge-base with `base`, or with the first default
 * base that exists. Includes uncommitted changes. Undefined when there's no
 * base to compare with, or when HEAD is the base without changes, such as on a
 * push to the default branch.
 */
export async function changedLines(base?: string): Promise<ChangedLines | undefined> {
  for (const ref of base ? [base] : defaultBases()) {
    if ((await tryGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])) === undefined) {
      continue;
    }
    const mergeBase = (await tryGit(["merge-base", ref, "HEAD"]))?.trim();
    if (!mergeBase) {
      throw new Error(
        `No merge-base between ${ref} and HEAD. Check out with fetch-depth: 0 to compare with ${ref}.`,
      );
    }
    // HEAD is on the base itself, such as a push to main: there's nothing to compare.
    const head = (await tryGit(["rev-parse", "HEAD"]))?.trim();
    const clean = (await tryGit(["diff", "--quiet", "HEAD"])) !== undefined;
    if (mergeBase === head && clean) return undefined;
    const diff = await tryGit([
      "diff",
      "--unified=0",
      "--no-renames",
      "--no-color",
      "--no-ext-diff",
      mergeBase,
    ]);
    if (diff === undefined) throw new Error(`git diff against ${ref} failed`);
    return { base: ref, files: parseDiff(diff) };
  }
  if (base) throw new Error(`base "${base}" doesn't resolve to a commit`);
  return undefined;
}
