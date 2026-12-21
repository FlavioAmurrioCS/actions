import { a as setOutput, i as setFailed, o as getExecOutput, t as getInput } from "./core.js";
import { r as writeFragment, t as fragmentDir } from "./fragment.js";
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
// src/actions/pre-commit.ts
const STATUS_LINE = /^(.+?)\.{3,}(?:\((.+)\))?(Passed|Failed|Skipped)$/;
const STATUS = {
	Passed: "success",
	Failed: "failure",
	Skipped: "skipped"
};
/** Parses `pre-commit run --verbose --color=never` output. */
function parsePreCommitOutput(text) {
	const hooks = [];
	const other = [];
	let current;
	let diffLines;
	const finish = () => {
		if (!current) return;
		const { lines, ...hook } = current;
		hooks.push({
			...hook,
			output: lines.join("\n").trim()
		});
		current = void 0;
	};
	for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
		if (diffLines) {
			diffLines.push(line);
			continue;
		}
		const status = line.match(STATUS_LINE);
		if (status) {
			finish();
			current = {
				name: status[1].trim(),
				status: STATUS[status[3]],
				reason: status[2],
				modifiedFiles: false,
				output: "",
				lines: []
			};
			continue;
		}
		if (line === "pre-commit hook(s) made changes.") {
			finish();
			continue;
		}
		if (line === "All changes made by hooks:") {
			finish();
			diffLines = [];
			continue;
		}
		if (!current) {
			other.push(line);
			continue;
		}
		const meta = line.match(/^- (hook id|exit code|duration): (.*)$/);
		if (meta && current.lines.length === 0) {
			if (meta[1] === "hook id") current.id = meta[2].trim();
			if (meta[1] === "exit code") current.exitCode = Number(meta[2]);
			continue;
		}
		if (line === "- files were modified by this hook" && current.lines.length === 0) {
			current.modifiedFiles = true;
			continue;
		}
		current.lines.push(line);
	}
	finish();
	const isHint = (l) => /^(If you are seeing this message in CI|To run `pre-commit` as part of git workflow)/.test(l);
	return {
		hooks,
		diff: diffLines?.join("\n").trim() || void 0,
		other: other.filter((l) => !isHint(l)).join("\n").trim()
	};
}
function hookNote(hook) {
	if (hook.status === "skipped") return hook.reason || "skipped";
	if (hook.status !== "failure") return void 0;
	const notes = [];
	if (hook.exitCode !== void 0) notes.push(`exit code ${hook.exitCode}`);
	if (hook.modifiedFiles) notes.push("modified files");
	return notes.join(", ") || void 0;
}
function buildPreCommitFragment(run, options) {
	const count = (s) => run.hooks.filter((h) => h.status === s).length;
	const ok = options.exitCode === 0;
	const details = [];
	for (const hook of run.hooks.filter((h) => h.status === "failure" && h.output)) details.push(`#### \`${hook.id ?? hook.name}\``, "", codeBlock(hook.output, "text"), "");
	if (run.diff) details.push("#### Changes made by hooks", "", codeBlock(run.diff, "diff"), "");
	if (!ok && run.other) details.push("#### Other output", "", codeBlock(run.other, "text"), "");
	if (!ok) details.push(`Reproduce locally: \`${options.command}\``);
	return {
		version: 1,
		id: options.id,
		title: options.title,
		status: ok ? "success" : "failure",
		sha: options.sha,
		summary: run.hooks.length ? `${count("success")} passed · ${count("failure")} failed · ${count("skipped")} skipped` : `exit code ${options.exitCode}`,
		items: run.hooks.map((hook) => ({
			name: hook.id ?? hook.name,
			status: hook.status,
			note: hookNote(hook)
		})),
		details: details.join("\n").trim() || void 0,
		runUrl: options.runUrl,
		order: options.order
	};
}
async function main() {
	const args = getInput("args").split(/\s+/).filter(Boolean);
	const id = getInput("id") || "pre-commit";
	const order = getInput("order");
	const command = [
		"pre-commit",
		"run",
		...args
	].join(" ");
	const result = await getExecOutput("pre-commit", [
		"run",
		...args,
		"--verbose",
		"--color=never"
	], { ignoreReturnCode: true });
	const fragment = buildPreCommitFragment(parsePreCommitOutput(`${result.stdout}\n${result.stderr}`), {
		id,
		title: getInput("title") || id,
		exitCode: result.exitCode,
		command,
		sha: headSha(),
		runUrl: runUrl(),
		order: order ? Number(order) : void 0
	});
	const file = await writeFragment(fragmentDir(getInput("fragment-dir")), fragment);
	setOutput("result", fragment.status);
	setOutput("fragment", file);
	if (result.exitCode !== 0) setFailed(`${command} failed (${fragment.summary})`);
}
export { buildPreCommitFragment, main, parsePreCommitOutput };
