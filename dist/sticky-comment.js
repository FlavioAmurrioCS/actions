import { _ as summary, a as info, d as warning, i as getInput, l as setOutput, s as notice } from "./core.js";
import { n as getOctokit$1, t as context } from "./github.js";
import { a as readFragments, r as fragmentDir } from "./fragment.js";
import { i as runUrl } from "./github-env.js";
import { i as parseRuns, n as commentMarker, r as compareRuns, s as renderSummary, t as buildComment } from "./render.js";
// src/actions/sticky-comment.ts
const STATES = [
	"complete",
	"pending",
	"cancelled"
];
async function main() {
	const state = getInput("state") || "complete";
	if (!STATES.includes(state)) throw new Error(`Invalid state "${state}". Use one of: ${STATES.join(", ")}`);
	if (state !== "complete") {
		const pr = commentablePr();
		if (pr) await warnOnError(() => postNotice(pr, state));
		return;
	}
	const dir = fragmentDir(getInput("fragment-dir"));
	const fragments = await readFragments(dir);
	if (!fragments.length) {
		notice(`No report fragments found in ${dir}; nothing to post.`);
		const pr = commentablePr();
		if (pr) await warnOnError(() => clearNotice(pr));
		return;
	}
	info(`Read ${fragments.length} fragment(s): ${fragments.map((f) => f.id).join(", ")}`);
	await summary.addRaw(renderSummary(fragments)).write();
	const pr = commentablePr();
	if (pr) await postReport(pr, fragments);
}
/** The PR to comment on, or undefined when there is none or the token can't comment on it. */
function commentablePr() {
	const { owner, repo } = context.repo;
	const pr = context.payload.pull_request;
	if (!pr) {
		info("Not a pull_request event: skipped the comment.");
		return;
	}
	const head = pr.head;
	const headRepo = head?.repo?.full_name;
	if (headRepo && headRepo !== `${owner}/${repo}`) {
		notice(`PR comes from the fork ${headRepo}: skipped the comment, see the job summary.`);
		return;
	}
	return {
		number: pr.number,
		headSha: head?.sha ?? context.sha
	};
}
/** A notice is a courtesy: failing to write one must not fail the job. */
async function warnOnError(write) {
	try {
		await write();
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		warning(`Couldn't update the notice in the PR comment: ${reason}`);
	}
}
async function postReport(pr, fragments) {
	const sticky = await findComment(pr);
	const run = currentRun("complete");
	const last = lastRun(sticky.body, run);
	if (last && compareRuns(last, run) > 0) {
		notice(`Run ${last.id} is newer and already wrote to the comment: skipped it.`);
		return;
	}
	await writeComment(pr, sticky, run, fragments);
}
/** Says that this run is in progress, or that it was cancelled. */
async function postNotice(pr, state) {
	const sticky = await findComment(pr);
	const run = currentRun(state);
	const last = lastRun(sticky.body, run);
	const order = last ? compareRuns(last, run) : -1;
	if (state === "pending" ? order >= 0 : order !== 0 || last?.state !== "pending") {
		info(state === "pending" ? "This run or a newer one already wrote to the comment: left it as it is." : "The comment doesn't say that this run is in progress: left it as it is.");
		return;
	}
	await writeComment(pr, sticky, run);
}
/** Without fragments there's no report to replace the notice, so say that instead. */
async function clearNotice(pr) {
	const sticky = await findComment(pr);
	const run = currentRun("empty");
	const last = lastRun(sticky.body, run);
	if (!last?.notice || compareRuns(last, run) > 0) return;
	await writeComment(pr, sticky, run);
}
function currentRun(state) {
	const { workflow, runId, runAttempt } = context;
	return {
		workflow,
		id: runId,
		attempt: runAttempt,
		state
	};
}
/** This workflow's last run that wrote to the comment. */
function lastRun(body, run) {
	return body ? parseRuns(body).find((r) => r.workflow === run.workflow) : void 0;
}
function getOctokit() {
	return getOctokit$1(getInput("github-token", { required: true }));
}
function commentKey() {
	return getInput("key") || "pr-report";
}
async function findComment(pr) {
	const octokit = getOctokit();
	const marker = commentMarker(commentKey());
	const [first, ...rest] = (await octokit.paginate(octokit.rest.issues.listComments, {
		...context.repo,
		issue_number: pr.number,
		per_page: 100
	})).filter((c) => c.body?.startsWith(marker));
	return {
		id: first?.id,
		body: first?.body,
		duplicates: rest.map((c) => c.id)
	};
}
async function writeComment(pr, sticky, run, fragments = []) {
	const octokit = getOctokit();
	const { owner, repo } = context.repo;
	const body = buildComment({
		key: commentKey(),
		fragments,
		existingBody: sticky.body,
		headSha: pr.headSha,
		run,
		runUrl: runUrl()
	});
	let comment;
	if (sticky.id) {
		({data: comment} = await octokit.rest.issues.updateComment({
			owner,
			repo,
			comment_id: sticky.id,
			body
		}));
		for (const comment_id of sticky.duplicates) await octokit.rest.issues.deleteComment({
			owner,
			repo,
			comment_id
		});
	} else ({data: comment} = await octokit.rest.issues.createComment({
		owner,
		repo,
		issue_number: pr.number,
		body
	}));
	setOutput("comment-id", String(comment.id));
	setOutput("comment-url", comment.html_url);
	info(`Updated ${comment.html_url}`);
}
export { main };
