import { c as setFailed } from "./core.js";
// src/index.ts
/**
* Every action, loaded lazily so each one ends up in its own chunk and a run
* only loads the code of the action it executes.
*/
const registry = {
	changie: () => import("./changie.js"),
	"coverage-report": () => import("./coverage-report.js"),
	"junit-report": () => import("./junit-report.js"),
	"pre-commit": () => import("./pre-commit.js"),
	"push-to-pr": () => import("./push-to-pr.js"),
	"python-dist-check": () => import("./python-dist-check.js"),
	release: () => import("./release.js"),
	"release-comments": () => import("./release-comments.js"),
	"sticky-comment": () => import("./sticky-comment.js"),
	"sticky-pr": () => import("./sticky-pr.js"),
	"sync-files": () => import("./sync-files.js")
};
const actionNames = Object.keys(registry);
/**
* Entry point used by every `<action>/<phase>.js` shim, and public in the npm
* package as `@flavioamurriocs/actions/run`. Reads the inputs from the
* environment, and fails the step instead of throwing.
*/
async function run(name, phase = "main") {
	try {
		const load = registry[name];
		if (!load) throw new Error(`Unknown action "${name}". Known actions: ${actionNames.join(", ")}`);
		const handler = (await load())[phase];
		if (!handler) throw new Error(`Action "${name}" has no "${phase}" step`);
		await handler();
	} catch (error) {
		setFailed(error instanceof Error ? error.message : String(error));
	}
}
export { actionNames, run };
