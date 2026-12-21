import { a as info, i as getInput, l as setOutput, r as getBooleanInput, s as notice } from "./core.js";
import { n as getOctokit, t as context } from "./github.js";
import { readFile } from "node:fs/promises";
import { n as stripHeading } from "./changelog.js";
// src/actions/release.ts
const SEMVER = /^v(\d+)\.(\d+)\.(\d+)$/;
function status(error) {
	return error.status;
}
async function getTag(octokit, owner, repo, tag) {
	try {
		const { data } = await octokit.rest.git.getRef({
			owner,
			repo,
			ref: `tags/${tag}`
		});
		return data.object.sha;
	} catch (error) {
		if (status(error) === 404) return void 0;
		throw error;
	}
}
/** Points `tag` at `sha`, creating it or force-moving it. */
async function moveTag(octokit, owner, repo, tag, sha) {
	if (await getTag(octokit, owner, repo, tag)) await octokit.rest.git.updateRef({
		owner,
		repo,
		ref: `tags/${tag}`,
		sha,
		force: true
	});
	else await octokit.rest.git.createRef({
		owner,
		repo,
		ref: `refs/tags/${tag}`,
		sha
	});
	info(`${tag} -> ${sha}`);
}
async function main() {
	const version = getInput("version", { required: true }).trim();
	const match = version.match(SEMVER);
	if (!match) throw new Error(`version must look like vX.Y.Z, got "${version}"`);
	const [, major, minor] = match;
	const octokit = getOctokit(getInput("token", { required: true }));
	const { owner, repo } = context.repo;
	const sha = getInput("sha") || context.sha;
	const existing = await getTag(octokit, owner, repo, version);
	if (existing) {
		notice(`${version} is already released (at ${existing.slice(0, 7)}); nothing to do.`);
		setOutput("released", "false");
		return;
	}
	await octokit.rest.git.createRef({
		owner,
		repo,
		ref: `refs/tags/${version}`,
		sha
	});
	info(`${version} -> ${sha}`);
	if (getBooleanInput("move-major")) await moveTag(octokit, owner, repo, `v${major}`, sha);
	if (getBooleanInput("move-minor")) await moveTag(octokit, owner, repo, `v${major}.${minor}`, sha);
	const notesFile = getInput("notes-file");
	const notes = notesFile ? stripHeading(await readFile(notesFile, "utf8")) : "";
	const { data: release } = await octokit.rest.repos.createRelease({
		owner,
		repo,
		tag_name: version,
		name: version,
		body: notes || void 0,
		generate_release_notes: !notes
	});
	setOutput("released", "true");
	setOutput("release-url", release.html_url);
	info(`Released ${release.html_url}`);
}
export { main };
