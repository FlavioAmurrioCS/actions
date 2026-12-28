import { p as getExecOutput, u as setSecret } from "./core.js";
// src/lib/git.ts
/** Runs git quietly and returns trimmed stdout; throws with stderr on failure. */
async function git(args) {
	const result = await getExecOutput("git", args, {
		silent: true,
		ignoreReturnCode: true
	});
	if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim() || result.stdout.trim()}`);
	return result.stdout.trim();
}
/** Needs the tags fetched, such as `actions/checkout` with `fetch-depth: 0`. */
async function tagExists(tag) {
	return (await getExecOutput("git", [
		"rev-parse",
		"-q",
		"--verify",
		`refs/tags/${tag}`
	], {
		silent: true,
		ignoreReturnCode: true
	})).exitCode === 0;
}
/**
* `-c` options that authenticate git over HTTPS with `token`, the way
* actions/checkout does, so the token never lands in .git/config.
*/
function authConfig(token, server = process.env.GITHUB_SERVER_URL) {
	const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
	setSecret(basic);
	return ["-c", `http.${server || "https://github.com"}/.extraheader=AUTHORIZATION: basic ${basic}`];
}
const BOT_IDENTITY = [
	"-c",
	"user.name=github-actions[bot]",
	"-c",
	"user.email=41898282+github-actions[bot]@users.noreply.github.com"
];
/** `-c` options that keep hooks from the repository or the runner's git config from running. */
const NO_HOOKS = ["-c", "core.hooksPath=/dev/null"];
export { tagExists as a, git as i, NO_HOOKS as n, authConfig as r, BOT_IDENTITY as t };
