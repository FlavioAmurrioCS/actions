import { _ as summary, a as info, i as getInput, l as setOutput, s as notice } from "./core.js";
import { n as getOctokit, t as context } from "./github.js";
import { n as fragmentDir, r as readFragments } from "./fragment.js";
import { n as commentMarker, r as renderSummary, t as buildComment } from "./render.js";
// src/actions/sticky-comment.ts
async function main() {
	const dir = fragmentDir(getInput("fragment-dir"));
	const key = getInput("key") || "pr-report";
	const fragments = await readFragments(dir);
	if (!fragments.length) {
		notice(`No report fragments found in ${dir}; nothing to post.`);
		return;
	}
	info(`Read ${fragments.length} fragment(s): ${fragments.map((f) => f.id).join(", ")}`);
	await summary.addRaw(renderSummary(fragments)).write();
	const { owner, repo } = context.repo;
	const pr = context.payload.pull_request;
	if (!pr) {
		info("Not a pull_request event: wrote the job summary only.");
		return;
	}
	const headRepo = pr.head?.repo?.full_name;
	if (headRepo && headRepo !== `${owner}/${repo}`) {
		notice(`PR comes from the fork ${headRepo}: skipped the comment, see the job summary.`);
		return;
	}
	const octokit = getOctokit(getInput("github-token", { required: true }));
	const issue_number = pr.number;
	const marker = commentMarker(key);
	const mine = (await octokit.paginate(octokit.rest.issues.listComments, {
		owner,
		repo,
		issue_number,
		per_page: 100
	})).filter((c) => c.body?.startsWith(marker));
	const body = buildComment({
		key,
		fragments,
		existingBody: mine[0]?.body,
		headSha: pr.head?.sha ?? context.sha
	});
	let comment;
	if (mine[0]) {
		({data: comment} = await octokit.rest.issues.updateComment({
			owner,
			repo,
			comment_id: mine[0].id,
			body
		}));
		for (const duplicate of mine.slice(1)) await octokit.rest.issues.deleteComment({
			owner,
			repo,
			comment_id: duplicate.id
		});
	} else ({data: comment} = await octokit.rest.issues.createComment({
		owner,
		repo,
		issue_number,
		body
	}));
	setOutput("comment-id", String(comment.id));
	setOutput("comment-url", comment.html_url);
	info(`Updated ${comment.html_url}`);
}
export { main };
