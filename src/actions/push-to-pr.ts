import * as core from "@actions/core";
import * as github from "@actions/github";
import { cpSync, existsSync, rmSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";
import { BOT_IDENTITY, authConfig, git } from "../lib/git.ts";
import { eventPayload } from "../lib/github-env.ts";

/** Hooks in the checkout or the runner's git config don't run for the commit or the push. */
const NO_HOOKS = ["-c", "core.hooksPath=/dev/null"];

function lines(input: string): string[] {
  return input
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** A repository-relative path, refusing ones that leave the checkout or touch .git. */
export function safePath(path: string): string {
  const clean = normalize(path).replace(/[\\/]+$/, "");
  const parts = clean.split(/[\\/]/);
  if (!clean || clean === "." || isAbsolute(path) || parts.includes("..")) {
    throw new Error(`paths must stay inside the repository, got "${path}"`);
  }
  if (parts[0] === ".git") throw new Error(`paths can't be in .git, got "${path}"`);
  return clean;
}

/**
 * Replaces each path in the working tree with its copy under `from`, which
 * mirrors the repository root. A path missing from `from` is deleted.
 */
export function copyFrom(from: string, paths: string[]): void {
  for (const path of paths) {
    const source = join(from, path);
    rmSync(path, { recursive: true, force: true });
    if (existsSync(source)) cpSync(source, path, { recursive: true });
  }
}

export async function main(): Promise<void> {
  const paths = lines(core.getInput("paths", { required: true })).map(safePath);
  const message = core.getInput("message", { required: true });
  const from = core.getInput("from");
  const pr = eventPayload().pull_request;
  const branch = core.getInput("branch") || process.env.GITHUB_HEAD_REF || "";
  if (!branch) throw new Error("branch is required outside a pull_request event");
  const expected = core.getInput("expected-sha") || pr?.head?.sha || "";
  core.setOutput("changed", "false");

  const head = await git(["rev-parse", "HEAD"]);
  if (expected && head !== expected) {
    core.notice(
      `${branch} is at ${head.slice(0, 7)}, not ${expected.slice(0, 7)}, which the files were built from. ` +
        "The run for the newer commit takes over.",
    );
    return;
  }

  if (from) copyFrom(from, paths);
  const pathspec = ["--", ...paths];
  await git(["add", "--all", ...pathspec]);
  if (!(await git(["diff", "--cached", "--name-only", ...pathspec]))) {
    core.notice("Nothing changed in paths; nothing to push.");
    return;
  }
  core.info(await git(["diff", "--cached", "--stat", ...pathspec]));
  // gitIgnoredAuthors in renovate.json lists this identity, so Renovate keeps rebasing the branch.
  await git([...BOT_IDENTITY, ...NO_HOOKS, "commit", "-m", message, ...pathspec]);
  const sha = await git(["rev-parse", "HEAD"]);

  const { owner, repo } = github.context.repo;
  const server = process.env.GITHUB_SERVER_URL || "https://github.com";
  const token = core.getInput("token", { required: true });
  // The token goes in a header on this command only, so the checkout needs no stored credentials.
  await git([
    ...authConfig(token),
    ...NO_HOOKS,
    "push",
    `${server}/${owner}/${repo}.git`,
    `HEAD:refs/heads/${branch}`,
  ]);
  core.setOutput("changed", "true");
  core.setOutput("sha", sha);
  core.info(`Pushed ${sha.slice(0, 7)} to ${branch}.`);
}
