import { d as warning, n as error } from "./core.js";
import { t as create } from "./glob.js";
/**
* Adds the annotations, up to GitHub's limit per step. Past the limit, the
* last annotation also says how many it left out. It stays on its own lines,
* so all of them show in the PR's diff. `total` counts what the annotations
* stand for, when some of it can't be annotated.
*/
function addAnnotations(level, annotations, leftOut, total = annotations.length) {
	const log = level === "error" ? error : warning;
	const shown = annotations.slice(0, 10);
	const left = annotations.length > 10 ? total - shown.length : 0;
	shown.forEach(({ message, properties }, i) => {
		const end = /[.!?]$/.test(message) ? " " : ". ";
		const more = left && i === shown.length - 1 ? `${end}${leftOut(left)}` : "";
		log(message + more, properties);
	});
}
// src/lib/reports.ts
const IF_NO_FILES = [
	"warn",
	"error",
	"ignore"
];
function parseIfNoFiles(input) {
	const value = input || "warn";
	if (!IF_NO_FILES.includes(value)) throw new Error(`Unknown if-no-files "${value}". Use warn, error or ignore.`);
	return value;
}
/** Files matching the glob patterns, one per line, sorted. */
async function findFiles(patterns) {
	if (!patterns.trim()) throw new Error("files is required: the reports to read.");
	return (await (await create(patterns, { matchDirectories: false })).glob()).sort();
}
export { parseIfNoFiles as n, addAnnotations as r, findFiles as t };
