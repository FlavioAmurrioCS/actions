import * as core from "@actions/core";
import * as github from "@actions/github";
import { fragmentDir, readFragments, type Fragment } from "../lib/fragment.ts";
import { runUrl } from "../lib/github-env.ts";
import {
  buildComment,
  commentMarker,
  compareRuns,
  parseRuns,
  renderSummary,
  type Run,
} from "../lib/render.ts";

const STATES = ["complete", "pending", "cancelled"] as const;
type State = (typeof STATES)[number];

export async function main(): Promise<void> {
  const state = (core.getInput("state") || "complete") as State;
  if (!STATES.includes(state)) {
    throw new Error(`Invalid state "${state}". Use one of: ${STATES.join(", ")}`);
  }
  if (state !== "complete") {
    const pr = commentablePr();
    if (pr) await warnOnError(() => postNotice(pr, state));
    return;
  }

  const dir = fragmentDir(core.getInput("fragment-dir"));
  const fragments = await readFragments(dir);
  if (!fragments.length) {
    core.notice(`No report fragments found in ${dir}; nothing to post.`);
    const pr = commentablePr();
    if (pr) await warnOnError(() => clearNotice(pr));
    return;
  }
  core.info(`Read ${fragments.length} fragment(s): ${fragments.map((f) => f.id).join(", ")}`);
  await core.summary.addRaw(renderSummary(fragments)).write();

  const pr = commentablePr();
  if (pr) await postReport(pr, fragments);
}

interface PullRequest {
  number: number;
  headSha: string;
}

/** The PR to comment on, or undefined when there is none or the token can't comment on it. */
function commentablePr(): PullRequest | undefined {
  const { owner, repo } = github.context.repo;
  const pr = github.context.payload.pull_request;
  if (!pr) {
    core.info("Not a pull_request event: skipped the comment.");
    return undefined;
  }
  const head = pr.head as { sha?: string; repo?: { full_name?: string } } | undefined;
  // Fork PRs get a read-only token. Commenting needs a workflow_run setup (not supported yet).
  const headRepo = head?.repo?.full_name;
  if (headRepo && headRepo !== `${owner}/${repo}`) {
    core.notice(`PR comes from the fork ${headRepo}: skipped the comment, see the job summary.`);
    return undefined;
  }
  return { number: pr.number, headSha: head?.sha ?? github.context.sha };
}

/** A notice is a courtesy: failing to write one must not fail the job. */
async function warnOnError(write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    core.warning(`Couldn't update the notice in the PR comment: ${reason}`);
  }
}

async function postReport(pr: PullRequest, fragments: Fragment[]): Promise<void> {
  const sticky = await findComment(pr);
  const run = currentRun("complete");
  const last = lastRun(sticky.body, run);
  if (last && compareRuns(last, run) > 0) {
    core.notice(`Run ${last.id} is newer and already wrote to the comment: skipped it.`);
    return;
  }
  await writeComment(pr, sticky, run, fragments);
}

/** Says that this run is in progress, or that it was cancelled. */
async function postNotice(pr: PullRequest, state: "pending" | "cancelled"): Promise<void> {
  const sticky = await findComment(pr);
  const run = currentRun(state);
  const last = lastRun(sticky.body, run);
  const order = last ? compareRuns(last, run) : -1;
  // `pending` must not replace this attempt's results. `cancelled` only replaces its own notice.
  const skip = state === "pending" ? order >= 0 : order !== 0 || last?.state !== "pending";
  if (skip) {
    core.info(
      state === "pending"
        ? "This run or a newer one already wrote to the comment: left it as it is."
        : "The comment doesn't say that this run is in progress: left it as it is.",
    );
    return;
  }
  await writeComment(pr, sticky, run);
}

/** Without fragments there's no report to replace the notice, so say that instead. */
async function clearNotice(pr: PullRequest): Promise<void> {
  const sticky = await findComment(pr);
  const run = currentRun("empty");
  const last = lastRun(sticky.body, run);
  if (!last?.notice || compareRuns(last, run) > 0) return;
  await writeComment(pr, sticky, run);
}

function currentRun(state: Run["state"]): Run {
  const { workflow, runId, runAttempt } = github.context;
  return { workflow, id: runId, attempt: runAttempt, state };
}

/** This workflow's last run that wrote to the comment. */
function lastRun(body: string | undefined, run: Run) {
  return body ? parseRuns(body).find((r) => r.workflow === run.workflow) : undefined;
}

interface StickyComment {
  /** Undefined until the first run creates the comment. */
  id?: number;
  body?: string;
  duplicates: number[];
}

function getOctokit() {
  return github.getOctokit(core.getInput("github-token", { required: true }));
}

function commentKey(): string {
  return core.getInput("key") || "pr-report";
}

async function findComment(pr: PullRequest): Promise<StickyComment> {
  const octokit = getOctokit();
  const marker = commentMarker(commentKey());
  const comments = await octokit.paginate(octokit.rest.issues.listComments, {
    ...github.context.repo,
    issue_number: pr.number,
    per_page: 100,
  });
  const [first, ...rest] = comments.filter((c) => c.body?.startsWith(marker));
  return { id: first?.id, body: first?.body, duplicates: rest.map((c) => c.id) };
}

async function writeComment(
  pr: PullRequest,
  sticky: StickyComment,
  run: Run,
  fragments: Fragment[] = [],
): Promise<void> {
  const octokit = getOctokit();
  const { owner, repo } = github.context.repo;
  const body = buildComment({
    key: commentKey(),
    fragments,
    existingBody: sticky.body,
    headSha: pr.headSha,
    run,
    runUrl: runUrl(),
  });

  let comment;
  if (sticky.id) {
    // Edit in place: edits don't notify subscribers, so re-runs don't spam the PR.
    ({ data: comment } = await octokit.rest.issues.updateComment({
      owner,
      repo,
      comment_id: sticky.id,
      body,
    }));
    for (const comment_id of sticky.duplicates) {
      await octokit.rest.issues.deleteComment({ owner, repo, comment_id });
    }
  } else {
    ({ data: comment } = await octokit.rest.issues.createComment({
      owner,
      repo,
      issue_number: pr.number,
      body,
    }));
  }
  core.setOutput("comment-id", String(comment.id));
  core.setOutput("comment-url", comment.html_url);
  core.info(`Updated ${comment.html_url}`);
}
