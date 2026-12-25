import * as core from "@actions/core";
import * as github from "@actions/github";
import { posix } from "node:path";
import { changieDirs } from "./changie.ts";

// Adapted from comment-release-fixes in jdx/workflows (MIT), which mise uses. This version asks
// GitHub which issues a PR closes instead of parsing its description, and can skip PRs that
// have no changelog entry.

type Octokit = ReturnType<typeof github.getOctokit>;

const SEMVER = /^v(\d+)\.(\d+)\.(\d+)$/;
const SQUASH_SUBJECT = /\(#([1-9]\d*)\)\s*$/;
const MERGE_SUBJECT = /^Merge pull request #([1-9]\d*)\b/i;

function semver(tag: string): [number, number, number] | undefined {
  const m = tag.match(SEMVER);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

function compare(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** The highest `vX.Y.Z` tag below `version`, or undefined when there's none. */
export function previousTag(tags: string[], version: string): string | undefined {
  const target = semver(version);
  if (!target) throw new Error(`version must look like vX.Y.Z, got "${version}"`);
  let best: { tag: string; v: [number, number, number] } | undefined;
  for (const tag of tags) {
    const v = semver(tag);
    if (v && compare(v, target) < 0 && (!best || compare(v, best.v) > 0)) best = { tag, v };
  }
  return best?.tag;
}

/** PR numbers named by squash-merge (`… (#N)`) or merge-commit subjects. */
export function prNumbers(messages: string[]): number[] {
  const numbers = new Set<number>();
  for (const message of messages) {
    const subject = message.split("\n", 1)[0] ?? "";
    const m = subject.match(SQUASH_SUBJECT) ?? subject.match(MERGE_SUBJECT);
    if (m) numbers.add(Number(m[1]));
  }
  return [...numbers].sort((a, b) => a - b);
}

/** `#1`, `#1 and #2`, `#1, #2 and #3`. */
export function listPrs(prs: number[]): string {
  const refs = prs.map((n) => `#${n}`);
  return refs.length < 2 ? refs.join("") : `${refs.slice(0, -1).join(", ")} and ${refs.at(-1)}`;
}

export function marker(key: string, version: string): string {
  return `<!-- ${key}:${version} -->`;
}

export function commentBody(opts: {
  key: string;
  version: string;
  releaseUrl: string;
  prs: number[];
  footer: string;
}): string {
  const sentence = `Released in [${opts.version}](${opts.releaseUrl}) by ${listPrs(opts.prs)}.`;
  const footer = opts.footer.trim();
  return `${marker(opts.key, opts.version)}\n${sentence}${footer ? `\n\n${footer}` : ""}`;
}

async function commitMessages(
  octokit: Octokit,
  owner: string,
  repo: string,
  base: string,
  head: string,
): Promise<{ shas: Set<string>; messages: string[] }> {
  const shas = new Set<string>();
  const messages: string[] = [];
  for (let page = 1; ; page++) {
    const { data } = await octokit.rest.repos.compareCommitsWithBasehead({
      owner,
      repo,
      basehead: `${base}...${head}`,
      per_page: 100,
      page,
    });
    for (const commit of data.commits) {
      shas.add(commit.sha);
      messages.push(commit.commit.message);
    }
    if (data.commits.length < 100 || shas.size >= data.total_commits) break;
  }
  return { shas, messages };
}

interface PullRequestInfo {
  merged: boolean;
  mergeCommit: { oid: string } | null;
  closingIssuesReferences: {
    nodes: { number: number; state: string; repository: { nameWithOwner: string } }[];
  };
}

const PULL_REQUEST_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      merged
      mergeCommit { oid }
      closingIssuesReferences(first: 100) {
        nodes { number state repository { nameWithOwner } }
      }
    }
  }
}`;

/** The PR, or null when `number` is an issue or doesn't exist. */
async function pullRequest(
  octokit: Octokit,
  owner: string,
  repo: string,
  number: number,
): Promise<PullRequestInfo | null> {
  try {
    const data = await octokit.graphql<{ repository: { pullRequest: PullRequestInfo | null } }>(
      PULL_REQUEST_QUERY,
      { owner, repo, number },
    );
    return data.repository.pullRequest;
  } catch (error) {
    const errors = (error as { errors?: { type?: string }[] }).errors;
    if (errors?.some((e) => e.type === "NOT_FOUND")) return null;
    throw error;
  }
}

async function addsEntry(
  octokit: Octokit,
  owner: string,
  repo: string,
  number: number,
  unreleased: string,
): Promise<boolean> {
  const files = await octokit.paginate(octokit.rest.pulls.listFiles, {
    owner,
    repo,
    pull_number: number,
    per_page: 100,
  });
  const dir = `${posix.normalize(unreleased).replace(/\/+$/, "")}/`;
  return files.some((f) => f.status === "added" && f.filename.startsWith(dir));
}

async function alreadyCommented(
  octokit: Octokit,
  owner: string,
  repo: string,
  issue: number,
  mark: string,
): Promise<boolean> {
  const comments = await octokit.paginate(octokit.rest.issues.listComments, {
    owner,
    repo,
    issue_number: issue,
    per_page: 100,
  });
  // Only a bot's comment counts, so someone pasting the marker can't block the real one.
  return comments.some((c) => c.user?.type === "Bot" && (c.body ?? "").includes(mark));
}

export async function main(): Promise<void> {
  const version = core.getInput("version", { required: true }).trim();
  if (!semver(version)) throw new Error(`version must look like vX.Y.Z, got "${version}"`);
  const requireEntry = core.getBooleanInput("require-changelog-entry");
  const dryRun = core.getBooleanInput("dry-run");
  const key = core.getInput("key") || "release-comments";
  const footer = core.getInput("footer");
  const octokit = github.getOctokit(core.getInput("token", { required: true }));
  const { owner, repo } = github.context.repo;
  const fullName = `${owner}/${repo}`.toLowerCase();
  core.setOutput("issues", "");

  let previous = core.getInput("previous-version").trim();
  if (!previous) {
    const tags = await octokit.paginate(octokit.rest.repos.listTags, {
      owner,
      repo,
      per_page: 100,
    });
    previous =
      previousTag(
        tags.map((t) => t.name),
        version,
      ) ?? "";
    if (!previous) {
      core.notice(`No release before ${version}; nothing to comment on.`);
      return;
    }
  }

  const { shas, messages } = await commitMessages(octokit, owner, repo, previous, version);
  const candidates = prNumbers(messages);
  core.info(
    `${previous}...${version}: ${shas.size} commit(s), PRs ${listPrs(candidates) || "none"}.`,
  );

  const unreleased = requireEntry ? (await changieDirs()).unreleased : "";
  /** Issue number -> the PRs in this release that close it. */
  const closedBy = new Map<number, number[]>();
  for (const number of candidates) {
    const pr = await pullRequest(octokit, owner, repo, number);
    // A subject can name any number: require a merged PR whose merge commit is in the range.
    if (!pr?.merged || !pr.mergeCommit || !shas.has(pr.mergeCommit.oid)) {
      core.info(`#${number}: not merged in this range; skipped.`);
      continue;
    }
    const issues = pr.closingIssuesReferences.nodes.filter(
      (i) => i.repository.nameWithOwner.toLowerCase() === fullName && i.state === "CLOSED",
    );
    if (!issues.length) continue;
    if (requireEntry && !(await addsEntry(octokit, owner, repo, number, unreleased))) {
      core.info(`#${number}: no changelog entry; skipped.`);
      continue;
    }
    for (const issue of issues)
      closedBy.set(issue.number, [...(closedBy.get(issue.number) ?? []), number]);
  }

  const server = process.env.GITHUB_SERVER_URL || "https://github.com";
  const releaseUrl = `${server}/${owner}/${repo}/releases/tag/${version}`;
  const mark = marker(key, version);
  const commented: number[] = [];
  for (const [issue, prs] of [...closedBy].sort(([a], [b]) => a - b)) {
    if (await alreadyCommented(octokit, owner, repo, issue, mark)) {
      core.info(`#${issue}: already has the ${version} comment.`);
      continue;
    }
    const body = commentBody({ key, version, releaseUrl, prs, footer });
    if (dryRun) {
      core.info(`[dry run] would comment on #${issue}:\n${body}`);
    } else {
      await octokit.rest.issues.createComment({ owner, repo, issue_number: issue, body });
      core.info(`Commented on #${issue} (from ${listPrs(prs)}).`);
    }
    commented.push(issue);
  }
  core.setOutput("issues", commented.join(","));
  if (!commented.length) core.notice(`No closed issues to comment on for ${version}.`);
}
