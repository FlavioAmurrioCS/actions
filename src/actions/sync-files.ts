import * as core from "@actions/core";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { CHANGES_DIR, fragmentDir, writeFragment } from "../lib/fragment.ts";
import { NO_HOOKS, authConfig, git } from "../lib/git.ts";
import { safePath } from "../lib/paths.ts";
import { plural, shortSha } from "../lib/render.ts";

interface Mapping {
  source: string;
  destination: string;
}

interface Copy extends Mapping {
  content: Buffer;
  executable: boolean;
  /** `same` when the destination already has the content and the executable bit. */
  state: "new" | "changed" | "same";
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** One line of `files`: `source => destination`, or one path for both. */
export function parseMapping(line: string): Mapping {
  const parts = line.split("=>").map((s) => s.trim());
  if (parts.length > 2 || parts.some((s) => !s)) {
    throw new Error('expected "source => destination" or one path');
  }
  const [source, destination = source] = parts as [string, string?];
  // "x => folder/" looks like a copy into the folder, but would write a file named "folder".
  if (/[\\/]$/.test(destination)) {
    throw new Error(`the destination must be a file, got "${destination}"`);
  }
  const clean = (path: string, root: string) => safePath(path, root).split(sep).join("/");
  return { source: clean(source, "source"), destination: clean(destination, "checkout") };
}

/**
 * Stats of `path` under `root`, or undefined when it doesn't exist. Refuses a symlink in any part of
 * the path, since it can point outside `root`. `root` itself can be one.
 */
function statInside(root: string, path: string): Stats | undefined {
  const parts = path.split("/");
  let stats: Stats | undefined;
  for (let i = 1; i <= parts.length; i++) {
    const current = parts.slice(0, i).join("/");
    stats = lstatSync(join(root, current), { throwIfNoEntry: false });
    if (!stats) return undefined;
    if (stats.isSymbolicLink()) throw new Error(`${current} is a symlink`);
    if (i < parts.length && !stats.isDirectory()) throw new Error(`${current} isn't a folder`);
  }
  return stats;
}

const isExecutable = (stats: Stats) => (stats.mode & 0o100) !== 0;

/** Checks one file and reads it, without writing anything. */
function prepare(from: string, { source, destination }: Mapping): Copy {
  const stats = statInside(from, source);
  if (!stats) throw new Error(`${source} doesn't exist in the source`);
  if (!stats.isFile()) throw new Error(`${source} isn't a file in the source`);
  const existing = statInside(".", destination);
  if (existing && !existing.isFile()) throw new Error(`${destination} isn't a file`);

  const content = readFileSync(join(from, source));
  const executable = isExecutable(stats);
  let state: Copy["state"] = "new";
  if (existing) {
    const same = isExecutable(existing) === executable && readFileSync(destination).equals(content);
    state = same ? "same" : "changed";
  }
  return { source, destination, content, executable, state };
}

/** Checks and reads every file. Reports all the problems at once. */
export function plan(from: string, lines: string[]): Copy[] {
  const copies: Copy[] = [];
  const problems: string[] = [];
  for (const line of lines) {
    try {
      const mapping = parseMapping(line);
      const { destination } = mapping;
      for (const { destination: other } of copies) {
        if (other === destination) throw new Error(`${destination} is listed twice`);
        if (`${other}/`.startsWith(`${destination}/`) || destination.startsWith(`${other}/`)) {
          throw new Error(`${destination} and ${other} can't both be files`);
        }
      }
      copies.push(prepare(from, mapping));
    } catch (error) {
      problems.push(`${line}: ${errorText(error)}`);
    }
  }
  if (problems.length) {
    throw new Error(`Nothing was copied. Problems in files:\n${problems.join("\n")}`);
  }
  return copies;
}

function write({ destination, content, executable }: Copy): void {
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, content);
  const { mode } = statSync(destination);
  chmodSync(destination, executable ? mode | 0o111 : mode & ~0o111);
}

/** Checks out one commit of `url` into the empty folder `dir`, and returns its SHA. */
async function fetchSource(dir: string, url: string, ref: string, token: string): Promise<string> {
  await git(["init", "-q", dir]);
  // The token goes in a header on this command only, so it never lands in a config file.
  const auth = token ? authConfig(token) : [];
  await git(["-C", dir, ...auth, "fetch", "-q", "--depth=1", "--", url, ref || "HEAD"]);
  // As actions/checkout does: LFS files stay pointers instead of being downloaded.
  process.env.GIT_LFS_SKIP_SMUDGE = "1";
  await git(["-C", dir, ...NO_HOOKS, "checkout", "-q", "--detach", "FETCH_HEAD"]);
  return git(["-C", dir, "rev-parse", "HEAD"]);
}

/** A URL links itself. Anything else, such as an image tag, shows as code. */
function sourceMarkdown(source: string): string {
  return /^https?:\/\//.test(source) ? source : `\`${source}\``;
}

export async function main(): Promise<void> {
  const repository = core.getInput("repository");
  const from = core.getInput("from");
  if (Boolean(repository) === Boolean(from)) {
    throw new Error(`Set either repository or from, not ${from ? "both" : "neither"}`);
  }
  if (repository && !/^[\w-]+\/[\w.-]+$/.test(repository)) {
    throw new Error(`repository must be owner/name, got "${repository}"`);
  }
  if (from && !statSync(from, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`from must be an existing folder, got "${from}"`);
  }
  const lines = core
    .getInput("files", { required: true })
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!lines.length) throw new Error("files lists no files");
  core.setOutput("changed", "false");

  let source = core.getInput("source");
  if (source) source = sourceMarkdown(source);
  let copies: Copy[];
  if (repository) {
    const url = `${process.env.GITHUB_SERVER_URL || "https://github.com"}/${repository}`;
    const dir = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), "sync-files-"));
    try {
      const sha = await fetchSource(
        dir,
        `${url}.git`,
        core.getInput("ref"),
        core.getInput("token"),
      );
      core.setOutput("sha", sha);
      core.info(`Copying from ${repository} at ${sha}.`);
      source ||= `[${repository}@${shortSha(sha)}](${url}/commit/${sha})`;
      copies = plan(dir, lines);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } else {
    copies = plan(from, lines);
  }

  const changed = copies.filter((copy) => copy.state !== "same");
  if (!changed.length) {
    core.notice("Every file is up to date; nothing to copy.");
    return;
  }
  for (const copy of changed) {
    write(copy);
    core.info(`${copy.source} => ${copy.destination} (${copy.state})`);
  }
  core.setOutput("changed", "true");
  core.setOutput("files", changed.map((copy) => copy.destination).join("\n"));

  await writeFragment(fragmentDir(core.getInput("fragment-dir"), CHANGES_DIR), {
    version: 1,
    // Each step in a job copies to its own files, so this gives each its own section.
    id: `sync-files:${copies[0]!.destination}`,
    title: repository ? `Sync files from ${repository}` : "Sync files",
    status: "neutral",
    summary: `Copied ${plural(changed.length, "file")}${source ? ` from ${source}` : ""}`,
    itemsSummary: plural(changed.length, "changed file"),
    items: changed.map((copy) => {
      const notes = [
        copy.state === "new" && "new",
        copy.source !== copy.destination && `from \`${copy.source}\``,
      ].filter(Boolean);
      return {
        name: copy.destination,
        status: "neutral",
        ...(notes.length ? { note: notes.join(", ") } : {}),
      };
    }),
  });
}
