import { a as info, c as setFailed, d as warning, i as getInput, l as setOutput, p as getExecOutput, r as getBooleanInput } from "./core.js";
import { n as XMLParser } from "./glob.js";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, normalize, relative, resolve } from "node:path";
import { i as writeFragment, n as fragmentDir } from "./fragment.js";
import { n as headSha, r as runUrl } from "./github-env.js";
import { r as plural } from "./render.js";
import { n as parseIfNoFiles, t as findFiles } from "./reports.js";
// src/lib/diff.ts
async function tryGit(args) {
	const result = await getExecOutput("git", args, {
		silent: true,
		ignoreReturnCode: true
	});
	return result.exitCode === 0 ? result.stdout : void 0;
}
/** The repository root, or undefined outside a git repository. */
async function repoRoot() {
	return (await tryGit(["rev-parse", "--show-toplevel"]))?.trim() || void 0;
}
/** Bases to try: a pull request's target branch first, then the remote's default branch. */
function defaultBases() {
	const target = process.env.GITHUB_BASE_REF;
	return [
		...target ? [`origin/${target}`] : [],
		"origin/HEAD",
		"origin/main",
		"origin/master"
	];
}
/** Lines that `git diff --unified=0` adds, per file. Deleted files have none. */
function parseDiff(diff) {
	const files = /* @__PURE__ */ new Map();
	let current;
	for (const line of diff.split("\n")) {
		if (line.startsWith("+++ ")) {
			const path = line.slice(4);
			current = void 0;
			if (path.startsWith("b/")) {
				current = /* @__PURE__ */ new Set();
				files.set(path.slice(2), current);
			}
			continue;
		}
		const hunk = line.match(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/);
		if (hunk && current) {
			const start = Number(hunk[1]);
			const count = hunk[2] === void 0 ? 1 : Number(hunk[2]);
			for (let n = start; n < start + count; n++) current.add(n);
		}
	}
	return files;
}
/**
* Lines changed since the merge-base with `base`, or with the first default
* base that exists. Includes uncommitted changes. Undefined when there's no
* base to compare with, or when HEAD is the base without changes, such as on a
* push to the default branch.
*/
async function changedLines(base) {
	for (const ref of base ? [base] : defaultBases()) {
		if (await tryGit([
			"rev-parse",
			"--verify",
			"--quiet",
			`${ref}^{commit}`
		]) === void 0) continue;
		const mergeBase = (await tryGit([
			"merge-base",
			ref,
			"HEAD"
		]))?.trim();
		if (!mergeBase) throw new Error(`No merge-base between ${ref} and HEAD. Check out with fetch-depth: 0 to compare with ${ref}.`);
		const head = (await tryGit(["rev-parse", "HEAD"]))?.trim();
		const clean = await tryGit([
			"diff",
			"--quiet",
			"HEAD"
		]) !== void 0;
		if (mergeBase === head && clean) return void 0;
		const diff = await tryGit([
			"diff",
			"--unified=0",
			"--no-renames",
			"--no-color",
			"--no-ext-diff",
			mergeBase
		]);
		if (diff === void 0) throw new Error(`git diff against ${ref} failed`);
		return {
			base: ref,
			files: parseDiff(diff)
		};
	}
	if (base) throw new Error(`base "${base}" doesn't resolve to a commit`);
}
// src/actions/coverage-report.ts
/**
* Picks the first candidate that exists. Relative paths are tried from the
* working directory, then from the root. Without a match, an absolute path
* under the root is made relative, and anything else is kept as written.
*/
function pathResolver(root, exists = existsSync) {
	const fromRoot = (abs) => relative(root, abs).split("\\").join("/");
	const inRoot = (abs) => !fromRoot(abs).startsWith("..") && !isAbsolute(fromRoot(abs));
	return (candidates) => {
		for (const candidate of candidates) {
			const found = (isAbsolute(candidate) ? [candidate] : [resolve(candidate), join(root, candidate)]).find((abs) => inRoot(abs) && exists(abs));
			if (found) return fromRoot(found);
		}
		for (const candidate of candidates) {
			if (!isAbsolute(candidate)) return normalize(candidate).split("\\").join("/");
			if (inRoot(candidate)) return fromRoot(candidate);
		}
		return candidates[0] ?? "";
	};
}
function fileCoverage(coverage, path) {
	let file = coverage.get(path);
	if (!file) {
		file = {
			lines: /* @__PURE__ */ new Map(),
			branches: /* @__PURE__ */ new Map()
		};
		coverage.set(path, file);
	}
	return file;
}
const parser = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: "@",
	parseTagValue: false,
	parseAttributeValue: false,
	isArray: (name) => [
		"source",
		"package",
		"class",
		"line"
	].includes(name)
});
function nodes(value) {
	if (!Array.isArray(value)) return [];
	return value.map((v) => typeof v === "object" && v !== null ? v : { "#text": v });
}
/** An attribute or text value; anything else, such as a nested element, reads as "". */
function str(value) {
	return typeof value === "string" || typeof value === "number" ? String(value) : "";
}
function child(node, name) {
	const value = node?.[name];
	return typeof value === "object" && value !== null ? value : void 0;
}
/** Cobertura XML, as written by coverage.py, Vitest, Jest, coverlet and others. */
function parseCobertura(xml, resolvePath) {
	const root = child(parser.parse(xml), "coverage");
	if (!root) throw new Error("no <coverage> root element");
	const sources = nodes(child(root, "sources")?.source).map((s) => str(s["#text"]).trim()).filter(Boolean);
	const namesBranches = xml.includes("missing-branches=");
	const coverage = /* @__PURE__ */ new Map();
	for (const pkg of nodes(child(root, "packages")?.package)) for (const cls of nodes(child(pkg, "classes")?.class)) {
		const filename = str(cls["@filename"]);
		if (!filename) continue;
		const file = fileCoverage(coverage, resolvePath([...sources.map((source) => join(source, filename)), filename]));
		for (const line of nodes(child(cls, "lines")?.line)) {
			const number = Number(line["@number"]);
			if (!Number.isInteger(number)) continue;
			file.lines.set(number, (file.lines.get(number) ?? 0) + Number(line["@hits"] ?? 0));
			const branches = str(line["@condition-coverage"]).match(/\((\d+)\/(\d+)\)/);
			if (line["@branch"] === "true" && branches) {
				const missing = str(line["@missing-branches"]);
				file.branches.set(number, {
					covered: Number(branches[1]),
					total: Number(branches[2]),
					...namesBranches ? { missed: {
						kind: "cobertura",
						names: new Set(missing.split(",").map((m) => m.trim()).filter(Boolean))
					} } : {}
				});
			}
		}
	}
	return coverage;
}
/** LCOV, as written by Vitest, Jest, c8, coverage.py, `cargo llvm-cov` and `lcov`. */
function parseLcov(text, resolvePath) {
	const coverage = /* @__PURE__ */ new Map();
	let file;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		const colon = line.indexOf(":");
		const key = colon === -1 ? line : line.slice(0, colon);
		const value = line.slice(colon + 1);
		if (key === "SF") file = fileCoverage(coverage, resolvePath([value]));
		else if (key === "end_of_record") file = void 0;
		else if (file && key === "DA") {
			const [number, hits] = value.split(",").map(Number);
			if (Number.isInteger(number)) file.lines.set(number, (file.lines.get(number) ?? 0) + (hits || 0));
		} else if (file && key === "BRDA") {
			const parts = value.split(",");
			const number = Number(parts[0]);
			const taken = parts.at(-1);
			if (!Number.isInteger(number)) continue;
			const branch = file.branches.get(number) ?? {
				covered: 0,
				total: 0,
				missed: {
					kind: "lcov",
					names: /* @__PURE__ */ new Set()
				}
			};
			branch.total++;
			if (taken && taken !== "-" && Number(taken) > 0) branch.covered++;
			else branch.missed?.names.add(`${parts[1]},${parts[2]}`);
			file.branches.set(number, branch);
		}
	}
	if (coverage.size === 0) throw new Error("no SF: records");
	return coverage;
}
/** Cobertura when the report is XML, otherwise LCOV. */
function reportFormat(text) {
	return text.trimStart().startsWith("<") ? "cobertura" : "lcov";
}
function parseCoverage(text, resolvePath) {
	return reportFormat(text) === "cobertura" ? parseCobertura(text, resolvePath) : parseLcov(text, resolvePath);
}
/**
* Merges two reports' branch coverage of a line. With named missed branches of
* the same kind, a branch stays missed only when both missed it. Otherwise the
* better count wins, which can be lower than the truth when the reports took
* different branches.
*/
function mergeBranches(a, b) {
	if (!a) return {
		...b,
		missed: b.missed && {
			...b.missed,
			names: new Set(b.missed.names)
		}
	};
	if (a.missed && b.missed && a.missed.kind === b.missed.kind && a.total === b.total) {
		const names = new Set([...a.missed.names].filter((name) => b.missed.names.has(name)));
		return {
			covered: a.total - names.size,
			total: a.total,
			missed: {
				kind: a.missed.kind,
				names
			}
		};
	}
	return {
		covered: Math.max(a.covered, b.covered),
		total: Math.max(a.total, b.total)
	};
}
/** Adds `from` to `into`: hits add up, and branches merge with `mergeBranches`. */
function mergeCoverage(into, from) {
	for (const [path, source] of from) {
		const target = fileCoverage(into, path);
		for (const [line, hits] of source.lines) target.lines.set(line, (target.lines.get(line) ?? 0) + hits);
		for (const [line, branch] of source.branches) target.branches.set(line, mergeBranches(target.branches.get(line), branch));
	}
	return into;
}
/** Whether the report names its missed branches, which LCOV and coverage.py's Cobertura do. */
function namesBranches(coverage) {
	for (const file of coverage.values()) for (const branch of file.branches.values()) if (branch.missed) return true;
	return false;
}
/**
* Merges reports in groups: those that name their missed branches by format,
* where the names compare, and those with counts only. The groups then merge
* by the higher count. That way the result doesn't depend on the order of the
* reports.
*/
function mergeReports(reports) {
	const groups = /* @__PURE__ */ new Map();
	for (const { format, coverage } of reports) {
		const group = namesBranches(coverage) ? format : "counts";
		groups.set(group, mergeCoverage(groups.get(group) ?? /* @__PURE__ */ new Map(), coverage));
	}
	const merged = /* @__PURE__ */ new Map();
	for (const group of [
		"cobertura",
		"lcov",
		"counts"
	]) {
		const coverage = groups.get(group);
		if (coverage) mergeCoverage(merged, coverage);
	}
	return merged;
}
function lineRatio(files) {
	const ratio = {
		covered: 0,
		total: 0
	};
	for (const file of files) for (const hits of file.lines.values()) {
		ratio.total++;
		if (hits > 0) ratio.covered++;
	}
	return ratio;
}
function branchRatio(files) {
	const ratio = {
		covered: 0,
		total: 0
	};
	for (const file of files) for (const branch of file.branches.values()) {
		ratio.covered += branch.covered;
		ratio.total += branch.total;
	}
	return ratio;
}
/** The percentage with one decimal, or undefined without data. */
function percent(ratio) {
	if (ratio.total === 0) return void 0;
	return Math.floor(ratio.covered / ratio.total * 1e3) / 10;
}
function formatPercent(value) {
	return `${Number.isInteger(value) ? value : value.toFixed(1)}%`;
}
/** Coverage of each changed file's changed lines. Lines without coverage data don't count. */
function changedFileCoverage(coverage, changes) {
	const result = [];
	for (const [path, lines] of changes.files) {
		const file = coverage.get(path);
		if (!file) continue;
		const coverable = [...lines].filter((n) => file.lines.has(n)).sort((a, b) => a - b);
		if (coverable.length === 0) continue;
		const uncovered = [];
		let run;
		for (const n of coverable) if (file.lines.get(n) > 0) run = void 0;
		else if (run) run[1] = n;
		else {
			run = [n, n];
			uncovered.push(run);
		}
		const missed = coverable.filter((n) => file.lines.get(n) === 0).length;
		result.push({
			path,
			changed: {
				covered: coverable.length - missed,
				total: coverable.length
			},
			uncovered,
			file
		});
	}
	return result.sort((a, b) => a.path.localeCompare(b.path));
}
function formatRanges(ranges) {
	return ranges.map(([a, b]) => a === b ? `${a}` : `${a}–${b}`).join(", ");
}
const MAX_ITEMS = 50;
function buildCoverageResult(coverage, changes, options) {
	const total = percent(lineRatio(coverage.values()));
	const branches = percent(branchRatio(coverage.values()));
	const changedFiles = changes ? changedFileCoverage(coverage, changes) : [];
	const changed = changedFiles.reduce((sum, f) => ({
		covered: sum.covered + f.changed.covered,
		total: sum.total + f.changed.total
	}), {
		covered: 0,
		total: 0
	});
	const diffCoverage = percent(changed);
	const missed = [];
	if (options.minCoverage !== void 0 && total !== void 0 && total < options.minCoverage) missed.push(`line coverage ${formatPercent(total)} is below ${formatPercent(options.minCoverage)}`);
	if (options.minDiffCoverage !== void 0 && diffCoverage !== void 0 && diffCoverage < options.minDiffCoverage) missed.push(`changed-line coverage ${formatPercent(diffCoverage)} is below ${formatPercent(options.minDiffCoverage)}`);
	const minimum = (value) => value === void 0 ? "" : ` (minimum ${formatPercent(value)})`;
	const summary = [
		total === void 0 ? "no coverage data" : `${formatPercent(total)} lines${minimum(options.minCoverage)}`,
		...branches === void 0 ? [] : [`${formatPercent(branches)} branches`],
		...changes ? [diffCoverage === void 0 ? "no changed lines to cover" : `${changed.covered}/${changed.total} changed lines covered` + (options.minDiffCoverage === void 0 ? "" : ` (${formatPercent(diffCoverage)}, minimum ${formatPercent(options.minDiffCoverage)})`)] : []
	].join(" · ");
	let status = "success";
	if (missed.length) status = "failure";
	else if (total === void 0 || changes && changed.total === 0) status = "neutral";
	const shown = changedFiles.slice(0, MAX_ITEMS);
	const details = [];
	if (missed.length) details.push(...missed.map((m) => `- **Below the minimum:** ${m}`), "");
	if (changedFiles.length) {
		details.push(`Changed files, compared with \`${changes.base}\`:`, "", "| File | Lines | Changed lines |", "| --- | --- | --- |");
		for (const f of changedFiles) {
			const fileTotal = percent(lineRatio([f.file]));
			details.push(`| \`${f.path}\` | ${fileTotal === void 0 ? "–" : formatPercent(fileTotal)} | ${f.changed.covered}/${f.changed.total} |`);
		}
	}
	return {
		fragment: {
			version: 1,
			id: options.id,
			title: options.title,
			status,
			sha: options.sha,
			summary,
			...shown.length ? {
				itemsSummary: plural(changedFiles.length, "changed file"),
				items: shown.map((f) => ({
					name: f.path,
					status: f.uncovered.length === 0 ? "success" : status === "failure" ? "failure" : "neutral",
					note: `${f.changed.covered}/${f.changed.total} changed lines` + (f.uncovered.length ? ` · not covered: ${formatRanges(f.uncovered)}` : "")
				}))
			} : {},
			details: details.join("\n").trim() || void 0,
			...missed.length ? { detailsOpen: true } : {},
			runUrl: options.runUrl,
			order: options.order
		},
		coverage: total,
		diffCoverage,
		missed,
		changedFiles
	};
}
/** GitHub keeps this many warning annotations per step and drops the rest. */
const MAX_ANNOTATIONS = 10;
/**
* Warns on each run of uncovered changed lines. Past GitHub's limit, the last
* warning also says how many runs it left out.
*/
function annotateUncovered(files) {
	const runs = files.flatMap((f) => f.uncovered.map(([start, end]) => ({
		path: f.path,
		start,
		end
	})));
	const shown = runs.slice(0, MAX_ANNOTATIONS);
	const left = runs.length - shown.length;
	shown.forEach(({ path, start, end }, i) => {
		const message = start === end ? `Line ${start} isn't covered by tests.` : `Lines ${start}–${end} aren't covered by tests.`;
		const more = left && i === shown.length - 1 ? ` ${plural(left, "more uncovered run")} of changed lines, without annotations. The coverage section lists them all.` : "";
		warning(message + more, {
			title: "Not covered",
			file: path,
			startLine: start,
			endLine: end
		});
	});
}
function percentInput(name) {
	const value = getInput(name).trim().replace(/%$/, "");
	if (!value) return void 0;
	const number = Number(value);
	if (!Number.isFinite(number) || number < 0 || number > 100) throw new Error(`${name} must be a percentage from 0 to 100, got "${value}"`);
	return number;
}
async function main() {
	const id = getInput("id") || "coverage";
	const order = getInput("order");
	const ifNoFiles = parseIfNoFiles(getInput("if-no-files"));
	const minCoverage = percentInput("min-coverage");
	const minDiffCoverage = percentInput("min-diff-coverage");
	const patterns = getInput("files");
	const files = await findFiles(patterns);
	const base = {
		id,
		title: getInput("title") || id
	};
	const meta = {
		sha: headSha(),
		runUrl: runUrl(),
		order: order ? Number(order) : void 0
	};
	const dir = fragmentDir(getInput("fragment-dir"));
	if (files.length === 0) {
		const message = `No coverage reports match ${patterns.trim().split("\n").join(", ")}`;
		if (ifNoFiles === "ignore") {
			info(message);
			setOutput("result", "neutral");
			return;
		}
		const fragment = {
			version: 1,
			...base,
			...meta,
			status: ifNoFiles === "error" ? "failure" : "neutral",
			summary: "No coverage report found",
			details: `${message}. Did the tests run with coverage?`
		};
		setOutput("fragment", await writeFragment(dir, fragment));
		setOutput("result", fragment.status);
		if (ifNoFiles === "error") setFailed(message);
		else warning(message);
		return;
	}
	const resolvePath = pathResolver(await repoRoot() ?? process.cwd());
	const reports = [];
	for (const file of files) try {
		const text = await readFile(file, "utf8");
		reports.push({
			format: reportFormat(text),
			coverage: parseCoverage(text, resolvePath)
		});
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new Error(`Couldn't read ${relative(process.cwd(), file)}: ${reason}`);
	}
	const coverage = mergeReports(reports);
	let changes;
	try {
		changes = await changedLines(getInput("base") || void 0);
	} catch (error) {
		warning(`Changed lines skipped: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (!changes) info("No base to compare with: reporting total coverage only.");
	const result = buildCoverageResult(coverage, changes, {
		...base,
		...meta,
		minCoverage,
		minDiffCoverage
	});
	if (getBooleanInput("annotate")) annotateUncovered(result.changedFiles);
	const file = await writeFragment(dir, result.fragment);
	info(`${result.fragment.title}: ${result.fragment.summary}`);
	setOutput("result", result.fragment.status);
	setOutput("fragment", file);
	setOutput("coverage", result.coverage === void 0 ? "" : String(result.coverage));
	setOutput("diff-coverage", result.diffCoverage === void 0 ? "" : String(result.diffCoverage));
	if (result.missed.length && getBooleanInput("fail-on-threshold")) setFailed(`Coverage below the minimum: ${result.missed.join("; ")}`);
}
export { annotateUncovered, branchRatio, buildCoverageResult, changedFileCoverage, formatRanges, lineRatio, main, mergeBranches, mergeCoverage, mergeReports, parseCobertura, parseCoverage, parseLcov, pathResolver, percent, reportFormat };
