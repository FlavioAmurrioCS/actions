import { a as info, i as getInput, l as setOutput, s as notice } from "./core.js";
import { n as getOctokit, t as context } from "./github.js";
import { n as fragmentDir, r as readFragments, t as CHANGES_DIR } from "./fragment.js";
import { n as authConfig, r as git, t as BOT_IDENTITY } from "./git.js";
import { t as buildComment } from "./render.js";
// src/actions/sticky-pr.ts
const FOOTER = "This PR is updated automatically: each run replaces the branch with a fresh commit on top of the base.";
/** Title: the input, else the only fragment's title, else a generic one. */
function prTitle(input, fragments) {
	if (input.trim()) return input.trim();
	if (fragments.length === 1) return fragments[0].title;
	return "Automated changes";
}
function prBody(key, fragments) {
	if (!fragments.length) return FOOTER;
	return `${buildComment({
		key,
		fragments,
		maxLength: 65e3
	})}\n\n---\n\n${FOOTER}`;
}
function lines(input) {
	return input.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
}
async function main() {
	const branch = getInput("branch", { required: true });
	const paths = lines(getInput("add-paths"));
	const pathspec = ["--", ...paths.length ? paths : ["."]];
	if (!await git([
		"status",
		"--porcelain",
		...pathspec
	])) {
		notice("No changes to commit; leaving any existing PR as it is.");
		setOutput("changed", "false");
		return;
	}
	const fragments = await readFragments(fragmentDir(getInput("fragment-dir"), CHANGES_DIR));
	const title = prTitle(getInput("title"), fragments);
	const message = getInput("commit-message") || title;
	const token = getInput("token", { required: true });
	const { owner, repo } = context.repo;
	const base = getInput("base") || context.payload.repository?.default_branch || "main";
	await git([
		"switch",
		"-C",
		branch
	]);
	await git([
		"add",
		"--all",
		...pathspec
	]);
	await git([
		...BOT_IDENTITY,
		"commit",
		"--no-verify",
		"-m",
		message
	]);
	const url = `${process.env.GITHUB_SERVER_URL || "https://github.com"}/${owner}/${repo}.git`;
	await git([
		...authConfig(token),
		"push",
		"--force",
		url,
		`HEAD:refs/heads/${branch}`
	]);
	info(`Pushed ${branch}.`);
	const octokit = getOctokit(token);
	const body = prBody(getInput("key") || "sticky-pr", fragments);
	const { data: open } = await octokit.rest.pulls.list({
		owner,
		repo,
		state: "open",
		head: `${owner}:${branch}`,
		base
	});
	let pr;
	if (open[0]) ({data: pr} = await octokit.rest.pulls.update({
		owner,
		repo,
		pull_number: open[0].number,
		title,
		body
	}));
	else ({data: pr} = await octokit.rest.pulls.create({
		owner,
		repo,
		head: branch,
		base,
		title,
		body
	}));
	setOutput("changed", "true");
	setOutput("pr-number", String(pr.number));
	setOutput("pr-url", pr.html_url);
	info(`${open[0] ? "Updated" : "Opened"} ${pr.html_url}`);
}
export { main, prBody, prTitle };
