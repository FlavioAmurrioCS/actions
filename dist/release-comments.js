import { a as info, i as getInput, l as setOutput, r as getBooleanInput, s as notice } from "./core.js";
import { n as getOctokit, t as context } from "./github.js";
import { posix } from "node:path";
import { changieDirs } from "./changie.js";
// src/actions/release-comments.ts
const SEMVER = /^v(\d+)\.(\d+)\.(\d+)$/;
const SQUASH_SUBJECT = /\(#([1-9]\d*)\)\s*$/;
const MERGE_SUBJECT = /^Merge pull request #([1-9]\d*)\b/i;
function semver(tag) {
	const m = tag.match(SEMVER);
	return m ? [
		Number(m[1]),
		Number(m[2]),
		Number(m[3])
	] : void 0;
}
function compare(a, b) {
	return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}
/** The highest `vX.Y.Z` tag below `version`, or undefined when there's none. */
function previousTag(tags, version) {
	const target = semver(version);
	if (!target) throw new Error(`version must look like vX.Y.Z, got "${version}"`);
	let best;
	for (const tag of tags) {
		const v = semver(tag);
		if (v && compare(v, target) < 0 && (!best || compare(v, best.v) > 0)) best = {
			tag,
			v
		};
	}
	return best?.tag;
}
/** PR numbers named by squash-merge (`… (#N)`) or merge-commit subjects. */
function prNumbers(messages) {
	const numbers = /* @__PURE__ */ new Set();
	for (const message of messages) {
		const subject = message.split("\n", 1)[0] ?? "";
		const m = subject.match(SQUASH_SUBJECT) ?? subject.match(MERGE_SUBJECT);
		if (m) numbers.add(Number(m[1]));
	}
	return [...numbers].sort((a, b) => a - b);
}
/** `#1`, `#1 and #2`, `#1, #2 and #3`. */
function listPrs(prs) {
	const refs = prs.map((n) => `#${n}`);
	return refs.length < 2 ? refs.join("") : `${refs.slice(0, -1).join(", ")} and ${refs.at(-1)}`;
}
function marker(key, version) {
	return `<!-- ${key}:${version} -->`;
}
function commentBody(opts) {
	const sentence = `Released in [${opts.version}](${opts.releaseUrl}) by ${listPrs(opts.prs)}.`;
	const footer = opts.footer.trim();
	return `${marker(opts.key, opts.version)}\n${sentence}${footer ? `\n\n${footer}` : ""}`;
}
async function commitMessages(octokit, owner, repo, base, head) {
	const shas = /* @__PURE__ */ new Set();
	const messages = [];
	for (let page = 1;; page++) {
		const { data } = await octokit.rest.repos.compareCommitsWithBasehead({
			owner,
			repo,
			basehead: `${base}...${head}`,
			per_page: 100,
			page
		});
		for (const commit of data.commits) {
			shas.add(commit.sha);
			messages.push(commit.commit.message);
		}
		if (data.commits.length < 100 || shas.size >= data.total_commits) break;
	}
	return {
		shas,
		messages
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
async function pullRequest(octokit, owner, repo, number) {
	try {
		return (await octokit.graphql(PULL_REQUEST_QUERY, {
			owner,
			repo,
			number
		})).repository.pullRequest;
	} catch (error) {
		if (error.errors?.some((e) => e.type === "NOT_FOUND")) return null;
		throw error;
	}
}
async function addsEntry(octokit, owner, repo, number, unreleased) {
	const files = await octokit.paginate(octokit.rest.pulls.listFiles, {
		owner,
		repo,
		pull_number: number,
		per_page: 100
	});
	const dir = `${posix.normalize(unreleased).replace(/\/+$/, "")}/`;
	return files.some((f) => f.status === "added" && f.filename.startsWith(dir));
}
async function alreadyCommented(octokit, owner, repo, issue, mark) {
	return (await octokit.paginate(octokit.rest.issues.listComments, {
		owner,
		repo,
		issue_number: issue,
		per_page: 100
	})).some((c) => c.user?.type === "Bot" && (c.body ?? "").includes(mark));
}
async function main() {
	const version = getInput("version", { required: true }).trim();
	if (!semver(version)) throw new Error(`version must look like vX.Y.Z, got "${version}"`);
	const requireEntry = getBooleanInput("require-changelog-entry");
	const dryRun = getBooleanInput("dry-run");
	const key = getInput("key") || "release-comments";
	const footer = getInput("footer");
	const octokit = getOctokit(getInput("token", { required: true }));
	const { owner, repo } = context.repo;
	const fullName = `${owner}/${repo}`.toLowerCase();
	setOutput("issues", "");
	let previous = getInput("previous-version").trim();
	if (!previous) {
		previous = previousTag((await octokit.paginate(octokit.rest.repos.listTags, {
			owner,
			repo,
			per_page: 100
		})).map((t) => t.name), version) ?? "";
		if (!previous) {
			notice(`No release before ${version}; nothing to comment on.`);
			return;
		}
	}
	const { shas, messages } = await commitMessages(octokit, owner, repo, previous, version);
	const candidates = prNumbers(messages);
	info(`${previous}...${version}: ${shas.size} commit(s), PRs ${listPrs(candidates) || "none"}.`);
	const unreleased = requireEntry ? (await changieDirs()).unreleased : "";
	/** Issue number -> the PRs in this release that close it. */
	const closedBy = /* @__PURE__ */ new Map();
	for (const number of candidates) {
		const pr = await pullRequest(octokit, owner, repo, number);
		if (!pr?.merged || !pr.mergeCommit || !shas.has(pr.mergeCommit.oid)) {
			info(`#${number}: not merged in this range; skipped.`);
			continue;
		}
		const issues = pr.closingIssuesReferences.nodes.filter((i) => i.repository.nameWithOwner.toLowerCase() === fullName && i.state === "CLOSED");
		if (!issues.length) continue;
		if (requireEntry && !await addsEntry(octokit, owner, repo, number, unreleased)) {
			info(`#${number}: no changelog entry; skipped.`);
			continue;
		}
		for (const issue of issues) closedBy.set(issue.number, [...closedBy.get(issue.number) ?? [], number]);
	}
	const releaseUrl = `${process.env.GITHUB_SERVER_URL || "https://github.com"}/${owner}/${repo}/releases/tag/${version}`;
	const mark = marker(key, version);
	const commented = [];
	for (const [issue, prs] of [...closedBy].sort(([a], [b]) => a - b)) {
		if (await alreadyCommented(octokit, owner, repo, issue, mark)) {
			info(`#${issue}: already has the ${version} comment.`);
			continue;
		}
		const body = commentBody({
			key,
			version,
			releaseUrl,
			prs,
			footer
		});
		if (dryRun) info(`[dry run] would comment on #${issue}:\n${body}`);
		else {
			await octokit.rest.issues.createComment({
				owner,
				repo,
				issue_number: issue,
				body
			});
			info(`Commented on #${issue} (from ${listPrs(prs)}).`);
		}
		commented.push(issue);
	}
	setOutput("issues", commented.join(","));
	if (!commented.length) notice(`No closed issues to comment on for ${version}.`);
}
export { commentBody, listPrs, main, marker, prNumbers, previousTag };
