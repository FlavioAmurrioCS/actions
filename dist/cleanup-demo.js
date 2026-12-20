import { i as saveState, n as getState, o as setOutput, r as info, t as getInput } from "./core.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
// src/actions/cleanup-demo.ts
function pre() {
	saveState("started-at", String(Date.now()));
	info("pre: recorded start time");
}
async function main() {
	const dir = await mkdtemp(join(process.env.RUNNER_TEMP || tmpdir(), "cleanup-demo-"));
	const file = join(dir, "scratch.txt");
	await writeFile(file, getInput("content") || "temporary data\n");
	saveState("dir", dir);
	setOutput("path", file);
	info(`main: created ${file}`);
}
async function post() {
	const dir = getState("dir");
	if (dir) {
		await rm(dir, {
			recursive: true,
			force: true
		});
		info(`post: removed ${dir}`);
	} else info("post: nothing to clean up");
	const startedAt = Number(getState("started-at"));
	if (startedAt) info(`post: ${((Date.now() - startedAt) / 1e3).toFixed(1)}s since pre`);
}
export { main, post, pre };
