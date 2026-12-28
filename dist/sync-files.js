import { a as info, i as getInput, l as setOutput, s as notice } from "./core.js";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { o as writeFragment, r as fragmentDir, t as CHANGES_DIR } from "./fragment.js";
import { i as git, n as NO_HOOKS, r as authConfig } from "./git.js";
import { t as safePath } from "./paths.js";
import { a as plural, c as shortSha } from "./render.js";
// src/actions/sync-files.ts
const errorText = (error) => error instanceof Error ? error.message : String(error);
/** One line of `files`: `source => destination`, or one path for both. */
function parseMapping(line) {
	const parts = line.split("=>").map((s) => s.trim());
	if (parts.length > 2 || parts.some((s) => !s)) throw new Error("expected \"source => destination\" or one path");
	const [source, destination = source] = parts;
	if (/[\\/]$/.test(destination)) throw new Error(`the destination must be a file, got "${destination}"`);
	const clean = (path, root) => safePath(path, root).split(sep).join("/");
	return {
		source: clean(source, "source"),
		destination: clean(destination, "checkout")
	};
}
/**
* Stats of `path` under `root`, or undefined when it doesn't exist. Refuses a symlink in any part of
* the path, since it can point outside `root`. `root` itself can be one.
*/
function statInside(root, path) {
	const parts = path.split("/");
	let stats;
	for (let i = 1; i <= parts.length; i++) {
		const current = parts.slice(0, i).join("/");
		stats = lstatSync(join(root, current), { throwIfNoEntry: false });
		if (!stats) return void 0;
		if (stats.isSymbolicLink()) throw new Error(`${current} is a symlink`);
		if (i < parts.length && !stats.isDirectory()) throw new Error(`${current} isn't a folder`);
	}
	return stats;
}
const isExecutable = (stats) => (stats.mode & 64) !== 0;
/** Checks one file and reads it, without writing anything. */
function prepare(from, { source, destination }) {
	const stats = statInside(from, source);
	if (!stats) throw new Error(`${source} doesn't exist in the source`);
	if (!stats.isFile()) throw new Error(`${source} isn't a file in the source`);
	const existing = statInside(".", destination);
	if (existing && !existing.isFile()) throw new Error(`${destination} isn't a file`);
	const content = readFileSync(join(from, source));
	const executable = isExecutable(stats);
	let state = "new";
	if (existing) state = isExecutable(existing) === executable && readFileSync(destination).equals(content) ? "same" : "changed";
	return {
		source,
		destination,
		content,
		executable,
		state
	};
}
/** Checks and reads every file. Reports all the problems at once. */
function plan(from, lines) {
	const copies = [];
	const problems = [];
	for (const line of lines) try {
		const mapping = parseMapping(line);
		const { destination } = mapping;
		for (const { destination: other } of copies) {
			if (other === destination) throw new Error(`${destination} is listed twice`);
			if (`${other}/`.startsWith(`${destination}/`) || destination.startsWith(`${other}/`)) throw new Error(`${destination} and ${other} can't both be files`);
		}
		copies.push(prepare(from, mapping));
	} catch (error) {
		problems.push(`${line}: ${errorText(error)}`);
	}
	if (problems.length) throw new Error(`Nothing was copied. Problems in files:\n${problems.join("\n")}`);
	return copies;
}
function write({ destination, content, executable }) {
	mkdirSync(dirname(destination), { recursive: true });
	writeFileSync(destination, content);
	const { mode } = statSync(destination);
	chmodSync(destination, executable ? mode | 73 : mode & -74);
}
/** Checks out one commit of `url` into the empty folder `dir`, and returns its SHA. */
async function fetchSource(dir, url, ref, token) {
	await git([
		"init",
		"-q",
		dir
	]);
	const auth = token ? authConfig(token) : [];
	await git([
		"-C",
		dir,
		...auth,
		"fetch",
		"-q",
		"--depth=1",
		"--",
		url,
		ref || "HEAD"
	]);
	process.env.GIT_LFS_SKIP_SMUDGE = "1";
	await git([
		"-C",
		dir,
		...NO_HOOKS,
		"checkout",
		"-q",
		"--detach",
		"FETCH_HEAD"
	]);
	return git([
		"-C",
		dir,
		"rev-parse",
		"HEAD"
	]);
}
/** A URL links itself. Anything else, such as an image tag, shows as code. */
function sourceMarkdown(source) {
	return /^https?:\/\//.test(source) ? source : `\`${source}\``;
}
async function main() {
	const repository = getInput("repository");
	const from = getInput("from");
	if (Boolean(repository) === Boolean(from)) throw new Error(`Set either repository or from, not ${from ? "both" : "neither"}`);
	if (repository && !/^[\w-]+\/[\w.-]+$/.test(repository)) throw new Error(`repository must be owner/name, got "${repository}"`);
	if (from && !statSync(from, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`from must be an existing folder, got "${from}"`);
	const lines = getInput("files", { required: true }).split("\n").map((s) => s.trim()).filter(Boolean);
	if (!lines.length) throw new Error("files lists no files");
	setOutput("changed", "false");
	let source = getInput("source");
	if (source) source = sourceMarkdown(source);
	let copies;
	if (repository) {
		const url = `${process.env.GITHUB_SERVER_URL || "https://github.com"}/${repository}`;
		const dir = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), "sync-files-"));
		try {
			const sha = await fetchSource(dir, `${url}.git`, getInput("ref"), getInput("token"));
			setOutput("sha", sha);
			info(`Copying from ${repository} at ${sha}.`);
			source ||= `[${repository}@${shortSha(sha)}](${url}/commit/${sha})`;
			copies = plan(dir, lines);
		} finally {
			rmSync(dir, {
				recursive: true,
				force: true
			});
		}
	} else copies = plan(from, lines);
	const changed = copies.filter((copy) => copy.state !== "same");
	if (!changed.length) {
		notice("Every file is up to date; nothing to copy.");
		return;
	}
	for (const copy of changed) {
		write(copy);
		info(`${copy.source} => ${copy.destination} (${copy.state})`);
	}
	setOutput("changed", "true");
	setOutput("files", changed.map((copy) => copy.destination).join("\n"));
	await writeFragment(fragmentDir(getInput("fragment-dir"), CHANGES_DIR), {
		version: 1,
		id: `sync-files:${copies[0].destination}`,
		title: repository ? `Sync files from ${repository}` : "Sync files",
		status: "neutral",
		summary: `Copied ${plural(changed.length, "file")}${source ? ` from ${source}` : ""}`,
		itemsSummary: plural(changed.length, "changed file"),
		items: changed.map((copy) => {
			const notes = [copy.state === "new" && "new", copy.source !== copy.destination && `from \`${copy.source}\``].filter(Boolean);
			return {
				name: copy.destination,
				status: "neutral",
				...notes.length ? { note: notes.join(", ") } : {}
			};
		})
	});
}
export { main, parseMapping, plan };
