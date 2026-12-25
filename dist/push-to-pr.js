import { a as info, i as getInput, l as setOutput, s as notice } from "./core.js";
import { t as context } from "./github.js";
import { cpSync, existsSync, rmSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";
import { n as authConfig, r as git, t as BOT_IDENTITY } from "./git.js";
import { n as eventPayload } from "./github-env.js";
// src/actions/push-to-pr.ts
/** Hooks in the checkout or the runner's git config don't run for the commit or the push. */
const NO_HOOKS = ["-c", "core.hooksPath=/dev/null"];
function lines(input) {
	return input.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
}
/** A repository-relative path, refusing ones that leave the checkout or touch .git. */
function safePath(path) {
	const clean = normalize(path).replace(/[\\/]+$/, "");
	const parts = clean.split(/[\\/]/);
	if (!clean || clean === "." || isAbsolute(path) || parts.includes("..")) throw new Error(`paths must stay inside the repository, got "${path}"`);
	if (parts[0] === ".git") throw new Error(`paths can't be in .git, got "${path}"`);
	return clean;
}
/**
* Replaces each path in the working tree with its copy under `from`, which
* mirrors the repository root. A path missing from `from` is deleted.
*/
function copyFrom(from, paths) {
	for (const path of paths) {
		const source = join(from, path);
		rmSync(path, {
			recursive: true,
			force: true
		});
		if (existsSync(source)) cpSync(source, path, { recursive: true });
	}
}
async function main() {
	const paths = lines(getInput("paths", { required: true })).map(safePath);
	const message = getInput("message", { required: true });
	const from = getInput("from");
	const pr = eventPayload().pull_request;
	const branch = getInput("branch") || process.env.GITHUB_HEAD_REF || "";
	if (!branch) throw new Error("branch is required outside a pull_request event");
	const expected = getInput("expected-sha") || pr?.head?.sha || "";
	setOutput("changed", "false");
	const head = await git(["rev-parse", "HEAD"]);
	if (expected && head !== expected) {
		notice(`${branch} is at ${head.slice(0, 7)}, not ${expected.slice(0, 7)}, which the files were built from. The run for the newer commit takes over.`);
		return;
	}
	if (from) copyFrom(from, paths);
	const pathspec = ["--", ...paths];
	await git([
		"add",
		"--all",
		...pathspec
	]);
	if (!await git([
		"diff",
		"--cached",
		"--name-only",
		...pathspec
	])) {
		notice("Nothing changed in paths; nothing to push.");
		return;
	}
	info(await git([
		"diff",
		"--cached",
		"--stat",
		...pathspec
	]));
	await git([
		...BOT_IDENTITY,
		...NO_HOOKS,
		"commit",
		"-m",
		message,
		...pathspec
	]);
	const sha = await git(["rev-parse", "HEAD"]);
	const { owner, repo } = context.repo;
	const server = process.env.GITHUB_SERVER_URL || "https://github.com";
	const token = getInput("token", { required: true });
	await git([
		...authConfig(token),
		...NO_HOOKS,
		"push",
		`${server}/${owner}/${repo}.git`,
		`HEAD:refs/heads/${branch}`
	]);
	setOutput("changed", "true");
	setOutput("sha", sha);
	info(`Pushed ${sha.slice(0, 7)} to ${branch}.`);
}
export { copyFrom, main, safePath };
