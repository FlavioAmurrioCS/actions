import { t as create } from "./glob.js";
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
export { parseIfNoFiles as n, findFiles as t };
