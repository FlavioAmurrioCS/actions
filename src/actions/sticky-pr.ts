import * as core from "@actions/core";
import * as github from "@actions/github";
import { CHANGES_DIR, fragmentDir, readFragments, type Fragment } from "../lib/fragment.ts";
import { BOT_IDENTITY, authConfig, git } from "../lib/git.ts";
import { buildComment } from "../lib/render.ts";

const FOOTER =
  "This PR is updated automatically: each run replaces the branch with a fresh commit on top of the base.";

/** Title: the input, else the only fragment's title, else a generic one. */
export function prTitle(input: string, fragments: Fragment[]): string {
  if (input.trim()) return input.trim();
  if (fragments.length === 1) return fragments[0]!.title;
  return "Automated changes";
}

export function prBody(key: string, fragments: Fragment[]): string {
  if (!fragments.length) return FOOTER;
  // Reuses the comment renderer for its sections and size limit; leaves room for the footer.
  return `${buildComment({ key, fragments, maxLength: 65_000 })}\n\n---\n\n${FOOTER}`;
}

function lines(input: string): string[] {
  return input
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function main(): Promise<void> {
  const branch = core.getInput("branch", { required: true });
  const paths = lines(core.getInput("add-paths"));
  const pathspec = ["--", ...(paths.length ? paths : ["."])];

  const status = await git(["status", "--porcelain", ...pathspec]);
  if (!status) {
    core.notice("No changes to commit; leaving any existing PR as it is.");
    core.setOutput("changed", "false");
    return;
  }

  const fragments = await readFragments(fragmentDir(core.getInput("fragment-dir"), CHANGES_DIR));
  const title = prTitle(core.getInput("title"), fragments);
  const message = core.getInput("commit-message") || title;
  const token = core.getInput("token", { required: true });
  const { owner, repo } = github.context.repo;
  const base =
    core.getInput("base") ||
    (github.context.payload.repository as { default_branch?: string } | undefined)
      ?.default_branch ||
    "main";

  await git(["switch", "-C", branch]);
  await git(["add", "--all", ...pathspec]);
  await git([...BOT_IDENTITY, "commit", "--no-verify", "-m", message]);
  const url = `${process.env.GITHUB_SERVER_URL || "https://github.com"}/${owner}/${repo}.git`;
  await git([...authConfig(token), "push", "--force", url, `HEAD:refs/heads/${branch}`]);
  core.info(`Pushed ${branch}.`);

  const octokit = github.getOctokit(token);
  const body = prBody(core.getInput("key") || "sticky-pr", fragments);
  const { data: open } = await octokit.rest.pulls.list({
    owner,
    repo,
    state: "open",
    head: `${owner}:${branch}`,
    base,
  });
  let pr;
  if (open[0]) {
    ({ data: pr } = await octokit.rest.pulls.update({
      owner,
      repo,
      pull_number: open[0].number,
      title,
      body,
    }));
  } else {
    ({ data: pr } = await octokit.rest.pulls.create({
      owner,
      repo,
      head: branch,
      base,
      title,
      body,
    }));
  }
  core.setOutput("changed", "true");
  core.setOutput("pr-number", String(pr.number));
  core.setOutput("pr-url", pr.html_url);
  core.info(`${open[0] ? "Updated" : "Opened"} ${pr.html_url}`);
}
