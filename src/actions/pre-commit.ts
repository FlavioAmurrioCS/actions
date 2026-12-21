import * as cache from "@actions/cache";
import * as core from "@actions/core";
import { getExecOutput } from "@actions/exec";
import { which } from "@actions/io";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fragmentDir, writeFragment, type Fragment, type Status } from "../lib/fragment.ts";
import { codeBlock, headSha, runUrl } from "../lib/github-env.ts";

export interface HookResult {
  name: string;
  id?: string;
  status: Status;
  /** Reason pre-commit printed before the status, such as "no files to check". */
  reason?: string;
  exitCode?: number;
  modifiedFiles: boolean;
  output: string;
}

export interface PreCommitRun {
  hooks: HookResult[];
  /** The `--show-diff-on-failure` diff. */
  diff?: string;
  /** Lines that belong to no hook, such as "An error has occurred". */
  other: string;
}

/** Removes the indent shared by all non-blank lines (prek indents hook output). */
function dedent(lines: string[]): string {
  const indents = lines.filter((l) => l.trim()).map((l) => l.match(/^ */)![0].length);
  const indent = indents.length ? Math.min(...indents) : 0;
  return lines.map((l) => l.slice(indent)).join("\n");
}

const STATUS_LINE = /^(.+?)\.{3,}(?:\((.+)\))?(Passed|Failed|Skipped)$/;
const STATUS: Record<string, Status> = { Passed: "success", Failed: "failure", Skipped: "skipped" };

/** Parses `pre-commit run --verbose --color=never` output. */
export function parsePreCommitOutput(text: string): PreCommitRun {
  const hooks: HookResult[] = [];
  const other: string[] = [];
  let current: (HookResult & { lines: string[] }) | undefined;
  let diffLines: string[] | undefined;

  const finish = () => {
    if (!current) return;
    const { lines, ...hook } = current;
    hooks.push({ ...hook, output: dedent(lines).trim() });
    current = undefined;
  };

  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (diffLines) {
      diffLines.push(line);
      continue;
    }
    const status = line.match(STATUS_LINE);
    if (status) {
      finish();
      current = {
        name: status[1]!.trim(),
        status: STATUS[status[3]!]!,
        reason: status[2],
        modifiedFiles: false,
        output: "",
        lines: [],
      };
      continue;
    }
    if (line === "pre-commit hook(s) made changes.") {
      finish();
      continue;
    }
    if (line === "All changes made by hooks:") {
      finish();
      diffLines = [];
      continue;
    }
    if (!current) {
      other.push(line);
      continue;
    }
    const meta = line.match(/^- (hook id|exit code|duration): (.*)$/);
    if (meta && current.lines.length === 0) {
      if (meta[1] === "hook id") current.id = meta[2]!.trim();
      if (meta[1] === "exit code") current.exitCode = Number(meta[2]);
      continue;
    }
    if (line === "- files were modified by this hook" && current.lines.length === 0) {
      current.modifiedFiles = true;
      continue;
    }
    current.lines.push(line);
  }
  finish();

  const isHint = (l: string) =>
    /^(If you are seeing this message in CI|To run `pre-commit` as part of git workflow)/.test(l);
  return {
    hooks,
    diff: diffLines?.join("\n").trim() || undefined,
    other: other
      .filter((l) => !isHint(l))
      .join("\n")
      .trim(),
  };
}

function hookNote(hook: HookResult): string | undefined {
  if (hook.status === "skipped") return hook.reason || "skipped";
  if (hook.status !== "failure") return undefined;
  const notes = [];
  if (hook.exitCode !== undefined) notes.push(`exit code ${hook.exitCode}`);
  if (hook.modifiedFiles) notes.push("modified files");
  return notes.join(", ") || undefined;
}

export interface FragmentOptions {
  id: string;
  title: string;
  exitCode: number;
  command: string;
  sha?: string;
  runUrl?: string;
  order?: number;
}

export function buildPreCommitFragment(run: PreCommitRun, options: FragmentOptions): Fragment {
  const count = (s: Status) => run.hooks.filter((h) => h.status === s).length;
  const ok = options.exitCode === 0;

  const details: string[] = [];
  for (const hook of run.hooks.filter((h) => h.status === "failure" && h.output)) {
    details.push(`#### \`${hook.id ?? hook.name}\``, "", codeBlock(hook.output, "text"), "");
  }
  if (run.diff) {
    details.push("#### Changes made by hooks", "", codeBlock(run.diff, "diff"), "");
  }
  if (!ok && run.other) {
    details.push("#### Other output", "", codeBlock(run.other, "text"), "");
  }
  if (!ok) details.push(`Reproduce locally: \`${options.command}\``);

  return {
    version: 1,
    id: options.id,
    title: options.title,
    status: ok ? "success" : "failure",
    sha: options.sha,
    summary: run.hooks.length
      ? `${count("success")} passed · ${count("failure")} failed · ${count("skipped")} skipped`
      : `exit code ${options.exitCode}`,
    items: run.hooks.map((hook) => ({
      name: hook.id ?? hook.name,
      status: hook.status,
      note: hookNote(hook),
    })),
    details: details.join("\n").trim() || undefined,
    runUrl: options.runUrl,
    order: options.order,
  };
}

export type Runner = "pre-commit" | "prek";

/** `auto` picks pre-commit when it's on PATH, otherwise prek. */
export async function resolveRunner(input: string): Promise<Runner> {
  if (input === "pre-commit" || input === "prek") return input;
  if (input && input !== "auto") {
    throw new Error(`Unknown runner "${input}". Use auto, pre-commit or prek.`);
  }
  if (await which("pre-commit", false)) return "pre-commit";
  if (await which("prek", false)) return "prek";
  throw new Error("Neither pre-commit nor prek is on PATH. Install one before this action.");
}

/** Where the runner keeps hook repos and environments. */
export async function cacheDir(runner: Runner): Promise<string> {
  if (runner === "prek") {
    const { stdout } = await getExecOutput("prek", ["cache", "dir"], { silent: true });
    return stdout.trim();
  }
  return (
    process.env.PRE_COMMIT_HOME ||
    join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "pre-commit")
  );
}

/** Same inputs as the upstream pre-commit action's key, plus the runner and its version. */
export async function cacheKey(runner: Runner): Promise<string> {
  const { stdout: version } = await getExecOutput(runner, ["--version"], { silent: true });
  const hash = createHash("sha256");
  for (const file of CONFIG_FILES) {
    if (existsSync(file)) hash.update(file).update(await readFile(file));
  }
  const parts = [
    `${runner}-hooks-v1`,
    process.env.RUNNER_OS ?? process.platform,
    process.arch,
    version.trim(),
    process.env.pythonLocation ?? "",
    hash.digest("hex"),
  ];
  return parts.join("|");
}

const CONFIG_FILES = [".pre-commit-config.yaml", ".pre-commit-config.yml"];

/** Cache problems are warnings: they must never fail the check itself. */
async function withCache<T>(runner: Runner, enabled: boolean, work: () => Promise<T>): Promise<T> {
  if (!enabled || !cache.isFeatureAvailable()) return work();
  let path = "";
  let key = "";
  let hit: string | undefined;
  try {
    [path, key] = [await cacheDir(runner), await cacheKey(runner)];
    hit = await cache.restoreCache([path], key);
    core.info(hit ? `Restored hook cache ${key}` : `No hook cache for ${key}`);
  } catch (error) {
    core.warning(`Hook cache restore failed: ${String(error)}`);
  }
  const result = await work();
  if (path && key && !hit && existsSync(path)) {
    try {
      await cache.saveCache([path], key);
      core.info(`Saved hook cache ${key}`);
    } catch (error) {
      core.warning(`Hook cache save failed: ${String(error)}`);
    }
  }
  return result;
}

export async function main(): Promise<void> {
  const args = core.getInput("args").split(/\s+/).filter(Boolean);
  const id = core.getInput("id") || "pre-commit";
  const order = core.getInput("order");
  const runner = await resolveRunner(core.getInput("runner"));
  const command = [runner, "run", ...args].join(" ");

  // --verbose prints each hook's id; --color=never keeps ANSI codes out of the parse.
  const result = await withCache(runner, core.getBooleanInput("cache"), () =>
    getExecOutput(runner, ["run", ...args, "--verbose", "--color=never"], {
      ignoreReturnCode: true,
    }),
  );

  const run = parsePreCommitOutput(`${result.stdout}\n${result.stderr}`);
  const fragment = buildPreCommitFragment(run, {
    id,
    title: core.getInput("title") || id,
    exitCode: result.exitCode,
    command,
    sha: headSha(),
    runUrl: runUrl(),
    order: order ? Number(order) : undefined,
  });
  const file = await writeFragment(fragmentDir(core.getInput("fragment-dir")), fragment);

  core.setOutput("result", fragment.status);
  core.setOutput("fragment", file);
  if (result.exitCode !== 0) {
    core.setFailed(`${command} failed (${fragment.summary})`);
  }
}
