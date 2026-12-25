import { readFileSync } from "node:fs";
// src/lib/github-env.ts
/** The triggering event's payload; empty outside Actions. Avoids loading @actions/github. */
function eventPayload() {
	const path = process.env.GITHUB_EVENT_PATH;
	if (!path) return {};
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return {};
	}
}
/** The commit the results describe: a PR's head, otherwise the pushed commit. */
function headSha() {
	return eventPayload().pull_request?.head?.sha || process.env.GITHUB_SHA || void 0;
}
function runUrl() {
	const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: id } = process.env;
	return server && repo && id ? `${server}/${repo}/actions/runs/${id}` : void 0;
}
/** Fenced code block whose fence is longer than any backtick run in `text`. */
function codeBlock(text, lang = "") {
	const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
	const fence = "`".repeat(longest + 1);
	return `${fence}${lang}\n${text}\n${fence}`;
}
export { runUrl as i, eventPayload as n, headSha as r, codeBlock as t };
