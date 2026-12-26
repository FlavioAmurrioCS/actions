import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
// src/lib/fragment.ts
const STATUSES = /* @__PURE__ */ new Set([
	"success",
	"failure",
	"skipped",
	"neutral"
]);
/** Reports for `sticky-comment`, such as lint results. */
const REPORT_DIR = "pr-report";
/** Descriptions of file changes for `sticky-pr`, such as a release roll-up. */
const CHANGES_DIR = "pr-changes";
/** Directory shared by producers and their consumer within one job. */
function defaultFragmentDir(name = REPORT_DIR) {
	return join(process.env.RUNNER_TEMP || tmpdir(), name);
}
/** `input` when set, such as an action's `fragment-dir` input, otherwise the default directory. */
function fragmentDir(input = "", name = REPORT_DIR) {
	return input.trim() || defaultFragmentDir(name);
}
/** File-name safe form of a fragment id. */
function fragmentFileName(id) {
	return `${id.replace(/[^\w.-]+/g, "_")}.json`;
}
async function writeFragment(dir, fragment) {
	await mkdir(dir, { recursive: true });
	const file = join(dir, fragmentFileName(fragment.id));
	await writeFile(file, `${JSON.stringify(fragment, null, 2)}\n`);
	return file;
}
function parseFragment(text, source = "fragment") {
	const data = JSON.parse(text);
	if (typeof data !== "object" || data === null) throw new Error(`${source}: not a JSON object`);
	const f = data;
	if (f.version !== 1) throw new Error(`${source}: unsupported version ${String(f.version)}`);
	if (typeof f.id !== "string" || !f.id) throw new Error(`${source}: missing "id"`);
	if (typeof f.title !== "string") throw new Error(`${source}: missing "title"`);
	if (typeof f.status !== "string" || !STATUSES.has(f.status)) throw new Error(`${source}: invalid "status" ${String(f.status)}`);
	return data;
}
/** Deepest path first, then by name. */
function byDepth(a, b) {
	return b.split(sep).length - a.split(sep).length || (a < b ? -1 : 1);
}
/**
* Reads every `*.json` fragment in `dir` (recursively, to allow merged artifacts). For the same id,
* a file nearer the top wins, so `writeFragment` to `dir` replaces one from an artifact's folder.
*/
async function readFragments(dir) {
	let entries;
	try {
		entries = await readdir(dir, { recursive: true });
	} catch (error) {
		if (error.code === "ENOENT") return [];
		throw error;
	}
	const byId = /* @__PURE__ */ new Map();
	for (const entry of entries.filter((e) => e.endsWith(".json")).sort(byDepth)) {
		const file = join(dir, entry);
		const fragment = parseFragment(await readFile(file, "utf8"), file);
		byId.set(fragment.id, fragment);
	}
	return [...byId.values()];
}
export { readFragments as a, parseFragment as i, REPORT_DIR as n, writeFragment as o, fragmentDir as r, CHANGES_DIR as t };
