import { a as info, g as which, i as getInput, l as setOutput, p as getExecOutput, s as notice } from "./core.js";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { n as stripHeading, t as demoteHeadings } from "./changelog.js";
import { i as writeFragment, n as fragmentDir, t as CHANGES_DIR } from "./fragment.js";
import { i as tagExists } from "./git.js";
import { r as headSha } from "./github-env.js";
// src/actions/changie.ts
const SEMVER = /^v\d+\.\d+\.\d+$/;
const BUMPS = /* @__PURE__ */ new Set([
	"auto",
	"major",
	"minor",
	"patch"
]);
/** What `changie latest` prints before the first release. */
const NO_RELEASE = "v0.0.0";
async function changie(args) {
	const result = await getExecOutput("changie", args, {
		silent: true,
		ignoreReturnCode: true
	});
	if (result.exitCode !== 0) throw new Error(`changie ${args.join(" ")} failed: ${result.stderr.trim() || result.stdout.trim()}`);
	return result.stdout.trim();
}
/** Folders from .changie.yaml, falling back to changie's defaults. */
async function changieDirs() {
	const config = [".changie.yaml", ".changie.yml"].find((f) => existsSync(f));
	const text = config ? await readFile(config, "utf8") : "";
	const key = (name, fallback) => text.match(new RegExp(`^${name}:\\s*["']?([^"'\\s#]+)`, "m"))?.[1] ?? fallback;
	const changes = key("changesDir", ".changes");
	return {
		changes,
		unreleased: join(changes, key("unreleasedDir", "unreleased"))
	};
}
async function pendingFragments() {
	try {
		return (await readdir((await changieDirs()).unreleased)).filter((f) => /\.ya?ml$/.test(f));
	} catch {
		return [];
	}
}
/** The latest release, or undefined before the first one. */
async function latestVersion() {
	const latest = await changie(["latest"]);
	return latest && latest !== NO_RELEASE ? latest : void 0;
}
/**
* `auto`/`major`/`minor`/`patch` become the next version; `vX.Y.Z` stays.
* Before the first release, a bump keyword gives `initial` when it's set.
*/
async function resolveVersion(input, initial) {
	const requested = input.trim() || "auto";
	let version = requested;
	if (BUMPS.has(requested)) version = initial && !await latestVersion() ? initial : await changie(["next", requested]);
	if (!SEMVER.test(version)) throw new Error(`version must be auto, major, minor, patch or vX.Y.Z, got "${version}"`);
	return version;
}
async function batch() {
	const fragments = await pendingFragments();
	if (!fragments.length) {
		notice("No unreleased changie fragments; nothing to release.");
		setOutput("changed", "false");
		return;
	}
	const version = await resolveVersion(getInput("version"), getInput("initial-version"));
	if (await tagExists(version)) throw new Error(`Tag ${version} already exists. Pass a later version.`);
	process.env.TZ = "UTC";
	await changie(["batch", version]);
	await changie(["merge"]);
	const notesFile = join((await changieDirs()).changes, `${version}.md`);
	const notes = stripHeading(await readFile(notesFile, "utf8"));
	info(`Prepared ${version} from ${fragments.length} fragment(s).`);
	setOutput("changed", "true");
	setOutput("version", version);
	setOutput("notes-file", notesFile);
	await writeFragment(fragmentDir(getInput("fragment-dir"), CHANGES_DIR), {
		version: 1,
		id: "changie",
		title: `Release ${version}`,
		status: "neutral",
		sha: headSha(),
		summary: `Rolls ${fragments.length} changelog ${fragments.length === 1 ? "entry" : "entries"} into \`${version}\``,
		details: demoteHeadings(notes),
		detailsOpen: true
	});
}
async function latest() {
	const version = await latestVersion();
	if (!version) {
		notice("Nothing is released yet.");
		setOutput("version", "");
		return;
	}
	const notesFile = join((await changieDirs()).changes, `${version}.md`);
	setOutput("version", version);
	setOutput("notes-file", existsSync(notesFile) ? notesFile : "");
}
async function main() {
	if (!await which("changie", false)) throw new Error("changie isn't on PATH. Install it first, for example with jdx/mise-action.");
	const command = getInput("command") || "batch";
	if (command === "batch") return batch();
	if (command === "latest") return latest();
	throw new Error(`Unknown command "${command}". Use batch or latest.`);
}
export { changieDirs, latestVersion, main, pendingFragments, resolveVersion };
