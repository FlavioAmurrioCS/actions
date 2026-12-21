import * as core from "@actions/core";
import { getExecOutput } from "@actions/exec";
import { which } from "@actions/io";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { demoteHeadings, stripHeading } from "../lib/changelog.ts";
import { CHANGES_DIR, fragmentDir, writeFragment } from "../lib/fragment.ts";
import { tagExists } from "../lib/git.ts";
import { headSha } from "../lib/github-env.ts";

const SEMVER = /^v\d+\.\d+\.\d+$/;
const BUMPS = new Set(["auto", "major", "minor", "patch"]);
/** What `changie latest` prints before the first release. */
const NO_RELEASE = "v0.0.0";

async function changie(args: string[]): Promise<string> {
  const result = await getExecOutput("changie", args, { silent: true, ignoreReturnCode: true });
  if (result.exitCode !== 0) {
    throw new Error(
      `changie ${args.join(" ")} failed: ${result.stderr.trim() || result.stdout.trim()}`,
    );
  }
  return result.stdout.trim();
}

/** Folders from .changie.yaml, falling back to changie's defaults. */
export async function changieDirs(): Promise<{ changes: string; unreleased: string }> {
  const config = [".changie.yaml", ".changie.yml"].find((f) => existsSync(f));
  const text = config ? await readFile(config, "utf8") : "";
  const key = (name: string, fallback: string) =>
    text.match(new RegExp(`^${name}:\\s*["']?([^"'\\s#]+)`, "m"))?.[1] ?? fallback;
  const changes = key("changesDir", ".changes");
  return { changes, unreleased: join(changes, key("unreleasedDir", "unreleased")) };
}

export async function pendingFragments(): Promise<string[]> {
  try {
    return (await readdir((await changieDirs()).unreleased)).filter((f) => /\.ya?ml$/.test(f));
  } catch {
    return [];
  }
}

/** The latest release, or undefined before the first one. */
export async function latestVersion(): Promise<string | undefined> {
  const latest = await changie(["latest"]);
  return latest && latest !== NO_RELEASE ? latest : undefined;
}

/**
 * `auto`/`major`/`minor`/`patch` become the next version; `vX.Y.Z` stays.
 * Before the first release, a bump keyword gives `initial` when it's set.
 */
export async function resolveVersion(input: string, initial: string): Promise<string> {
  const requested = input.trim() || "auto";
  let version = requested;
  if (BUMPS.has(requested)) {
    version = initial && !(await latestVersion()) ? initial : await changie(["next", requested]);
  }
  if (!SEMVER.test(version)) {
    throw new Error(`version must be auto, major, minor, patch or vX.Y.Z, got "${version}"`);
  }
  return version;
}

async function batch(): Promise<void> {
  const fragments = await pendingFragments();
  if (!fragments.length) {
    core.notice("No unreleased changie fragments; nothing to release.");
    core.setOutput("changed", "false");
    return;
  }
  const version = await resolveVersion(core.getInput("version"), core.getInput("initial-version"));
  if (await tagExists(version)) {
    throw new Error(`Tag ${version} already exists. Pass a later version.`);
  }

  // UTC, so the heading date doesn't depend on the runner's time zone.
  process.env.TZ = "UTC";
  await changie(["batch", version]);
  await changie(["merge"]);

  const notesFile = join((await changieDirs()).changes, `${version}.md`);
  const notes = stripHeading(await readFile(notesFile, "utf8"));
  core.info(`Prepared ${version} from ${fragments.length} fragment(s).`);
  core.setOutput("changed", "true");
  core.setOutput("version", version);
  core.setOutput("notes-file", notesFile);

  await writeFragment(fragmentDir(core.getInput("fragment-dir"), CHANGES_DIR), {
    version: 1,
    id: "changie",
    title: `Release ${version}`,
    status: "neutral",
    // The commit the release is cut from, shown next to the summary.
    sha: headSha(),
    summary: `Rolls ${fragments.length} changelog ${fragments.length === 1 ? "entry" : "entries"} into \`${version}\``,
    // The notes are the point of a release PR: show them, nested under the section title.
    details: demoteHeadings(notes),
    detailsOpen: true,
  });
}

async function latest(): Promise<void> {
  const version = await latestVersion();
  if (!version) {
    core.notice("Nothing is released yet.");
    core.setOutput("version", "");
    return;
  }
  const notesFile = join((await changieDirs()).changes, `${version}.md`);
  core.setOutput("version", version);
  core.setOutput("notes-file", existsSync(notesFile) ? notesFile : "");
}

export async function main(): Promise<void> {
  if (!(await which("changie", false))) {
    throw new Error("changie isn't on PATH. Install it first, for example with jdx/mise-action.");
  }
  const command = core.getInput("command") || "batch";
  if (command === "batch") return batch();
  if (command === "latest") return latest();
  throw new Error(`Unknown command "${command}". Use batch or latest.`);
}
