import * as core from "@actions/core";
import * as github from "@actions/github";
import { fragmentDir, readFragments } from "../lib/fragment.ts";
import { buildComment, commentMarker, renderSummary } from "../lib/render.ts";

export async function main(): Promise<void> {
  const dir = fragmentDir(core.getInput("fragment-dir"));
  const key = core.getInput("key") || "pr-report";
  const fragments = await readFragments(dir);
  if (!fragments.length) {
    core.notice(`No report fragments found in ${dir}; nothing to post.`);
    return;
  }
  core.info(`Read ${fragments.length} fragment(s): ${fragments.map((f) => f.id).join(", ")}`);

  await core.summary.addRaw(renderSummary(fragments)).write();

  const { owner, repo } = github.context.repo;
  const pr = github.context.payload.pull_request;
  if (!pr) {
    core.info("Not a pull_request event: wrote the job summary only.");
    return;
  }
  // Fork PRs get a read-only token. Commenting needs a workflow_run setup (not supported yet).
  const headRepo = (pr.head as { repo?: { full_name?: string } } | undefined)?.repo?.full_name;
  if (headRepo && headRepo !== `${owner}/${repo}`) {
    core.notice(`PR comes from the fork ${headRepo}: skipped the comment, see the job summary.`);
    return;
  }

  const octokit = github.getOctokit(core.getInput("github-token", { required: true }));
  const issue_number = pr.number;
  const marker = commentMarker(key);
  const comments = await octokit.paginate(octokit.rest.issues.listComments, {
    owner,
    repo,
    issue_number,
    per_page: 100,
  });
  const mine = comments.filter((c) => c.body?.startsWith(marker));

  const body = buildComment({
    key,
    fragments,
    existingBody: mine[0]?.body,
    headSha: (pr.head as { sha?: string } | undefined)?.sha ?? github.context.sha,
  });

  let comment;
  if (mine[0]) {
    // Edit in place: edits don't notify subscribers, so re-runs don't spam the PR.
    ({ data: comment } = await octokit.rest.issues.updateComment({
      owner,
      repo,
      comment_id: mine[0].id,
      body,
    }));
    for (const duplicate of mine.slice(1)) {
      await octokit.rest.issues.deleteComment({ owner, repo, comment_id: duplicate.id });
    }
  } else {
    ({ data: comment } = await octokit.rest.issues.createComment({
      owner,
      repo,
      issue_number,
      body,
    }));
  }
  core.setOutput("comment-id", String(comment.id));
  core.setOutput("comment-url", comment.html_url);
  core.info(`Updated ${comment.html_url}`);
}
