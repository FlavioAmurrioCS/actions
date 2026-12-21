import * as core from "@actions/core";
import { getExecOutput } from "@actions/exec";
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
    hooks.push({ ...hook, output: lines.join("\n").trim() });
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

export async function main(): Promise<void> {
  const args = core.getInput("args").split(/\s+/).filter(Boolean);
  const id = core.getInput("id") || "pre-commit";
  const order = core.getInput("order");
  const command = ["pre-commit", "run", ...args].join(" ");

  // --verbose prints each hook's id; --color=never keeps ANSI codes out of the parse.
  const result = await getExecOutput("pre-commit", ["run", ...args, "--verbose", "--color=never"], {
    ignoreReturnCode: true,
  });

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
