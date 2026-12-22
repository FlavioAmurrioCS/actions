import { a as info, c as setFailed, d as warning, i as getInput, l as setOutput, r as getBooleanInput } from "./core.js";
import { n as XMLParser } from "./glob.js";
import { readFile } from "node:fs/promises";
import { basename, dirname, extname, relative } from "node:path";
import { i as writeFragment, n as fragmentDir } from "./fragment.js";
import { n as headSha, r as runUrl, t as codeBlock } from "./github-env.js";
import { n as parseIfNoFiles, r as addAnnotations, t as findFiles } from "./reports.js";
import { r as plural } from "./render.js";
// src/actions/junit-report.ts
const parser = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: "@",
	textNodeName: "#text",
	parseTagValue: false,
	parseAttributeValue: false,
	trimValues: false,
	htmlEntities: true,
	isArray: (name) => [
		"testsuite",
		"testcase",
		"failure",
		"error",
		"skipped",
		"flakyFailure",
		"flakyError",
		"rerunFailure",
		"rerunError",
		"system-out",
		"system-err"
	].includes(name)
});
function nodes(value) {
	if (!Array.isArray(value)) return [];
	return value.map((v) => typeof v === "object" && v !== null ? v : { "#text": String(v) });
}
function attr(node, name) {
	const value = node[`@${name}`];
	return typeof value === "string" ? value : void 0;
}
function text(node) {
	const value = node["#text"];
	return typeof value === "string" ? value : "";
}
function seconds(node) {
	const value = Number(attr(node, "time"));
	return Number.isFinite(value) ? value : void 0;
}
/** pytest adds a "--- Captured Out ---" banner to captured output. */
function capturedOutput(test) {
	return [...nodes(test["system-out"]), ...nodes(test["system-err"])].map((n) => text(n).replace(/^-+ Captured [^\n]* -+$/gm, "").trim()).filter(Boolean).join("\n\n") || void 0;
}
/**
* Files the failure could point at: the `file` attribute, or the class name
* when it's a path (Vitest) or a dotted module (pytest's `tests.test_api`).
*/
function candidateFiles(test) {
	const files = /* @__PURE__ */ new Set();
	const file = attr(test, "file");
	if (file) files.add(file);
	const classname = attr(test, "classname") ?? "";
	if (/[/\\]|\.\w+$/.test(classname)) files.add(classname);
	const parts = classname.split(".");
	for (let i = parts.length; i > 0; i--) files.add(`${parts.slice(0, i).join("/")}.py`);
	return [...files];
}
function escapeRegExp(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
/**
* The line a failure points at in the test's file: the first `file:line` in
* its text, which is the frame in the test itself. Falls back to the `line`
* attribute, which pytest writes 0-based.
*/
function failureLocation(test, body, suite) {
	for (const file of candidateFiles(test)) {
		const match = body.match(new RegExp(`(?:^|[\\s(])${escapeRegExp(file)}:(\\d+)`, "m"));
		if (match) return {
			file,
			line: Number(match[1])
		};
	}
	const file = attr(test, "file");
	const line = Number(attr(test, "line"));
	if (!file) return {};
	if (!Number.isInteger(line)) return { file };
	return {
		file,
		line: suite === "pytest" ? line + 1 : line
	};
}
function testName(test) {
	const name = attr(test, "name") ?? "";
	const classname = attr(test, "classname") ?? "";
	if (!classname || name === classname || name.startsWith(`${classname} `)) return name || classname;
	return `${classname}::${name}`;
}
/**
* pytest's node id, such as `tests/test_api.py::TestUser::test_name`, which
* `pytest` accepts to rerun the test. Needs the test's file, to tell the module
* from the class in `tests.test_api.TestUser`.
*/
function pytestNodeId(test, file) {
	if (!file?.endsWith(".py")) return void 0;
	const classname = attr(test, "classname") ?? "";
	const module = file.slice(0, -3).replace(/[/\\]/g, ".");
	if (classname !== module && !classname.startsWith(`${module}.`)) return void 0;
	return [
		file,
		...classname.slice(module.length).split(".").filter(Boolean),
		attr(test, "name") ?? ""
	].join("::");
}
function parseCase(test, suite) {
	const failure = [...nodes(test.failure), ...nodes(test.error)][0];
	const skipped = nodes(test.skipped)[0];
	const flaky = [...nodes(test.flakyFailure), ...nodes(test.flakyError)].length > 0;
	const output = capturedOutput(test);
	const name = pytestNodeId(test, attr(test, "file")) ?? testName(test);
	if (failure) {
		const body = text(failure).trim();
		const location = failureLocation(test, body, suite);
		return {
			name: pytestNodeId(test, location.file) ?? name,
			status: "failure",
			flaky: false,
			message: attr(failure, "message") || body.split("\n")[0] || void 0,
			text: body || void 0,
			output,
			...location
		};
	}
	if (skipped) return {
		name,
		status: "skipped",
		flaky,
		message: attr(skipped, "message") || void 0
	};
	return {
		name,
		status: "success",
		flaky
	};
}
function collect(suite, parentName, cases) {
	const name = attr(suite, "name") ?? parentName;
	for (const test of nodes(suite.testcase)) cases.push(parseCase(test, name));
	for (const child of nodes(suite.testsuite)) collect(child, name, cases);
}
/** Parses a JUnit XML report. Counts come from the test cases, not the suites' attributes. */
function parseJUnit(xml) {
	const doc = parser.parse(xml);
	const root = "testsuites" in doc ? nodes([doc.testsuites])[0] : void 0;
	const suites = root ? nodes(root.testsuite) : nodes(doc.testsuite);
	if (!root && suites.length === 0) throw new Error("no <testsuites> or <testsuite> root element");
	const cases = [];
	for (const suite of suites) collect(suite, "", cases);
	return {
		cases,
		time: (root ? seconds(root) : void 0) ?? suites.reduce((sum, suite) => sum + (seconds(suite) ?? nodes(suite.testcase).reduce((caseSum, test) => caseSum + (seconds(test) ?? 0), 0)), 0)
	};
}
function formatDuration(totalSeconds) {
	if (totalSeconds < 1) return `${Math.round(totalSeconds * 1e3)}ms`;
	if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;
	const minutes = Math.floor(totalSeconds / 60);
	return `${minutes}m ${Math.round(totalSeconds - minutes * 60)}s`;
}
/**
* The label for a report, from a template: `{dir}` is the name of the report's
* folder, where download-artifact puts each artifact, and `{file}` its file
* name without the extension.
*/
function reportLabel(template, file) {
	return template.replace(/\{(\w*)\}/g, (_, key) => {
		if (key === "dir") return basename(dirname(file));
		if (key === "file") return basename(file, extname(file));
		throw new Error(`Unknown placeholder {${key}} in label. Use {dir} or {file}.`);
	});
}
/**
* Drops the start that every label shares, up to a `-`, `_` or space, so
* `junit-3.12` and `junit-3.13` become `3.12` and `3.13`.
*/
function trimSharedPrefix(labels) {
	if (labels.length < 2) return labels;
	let shared = labels[0];
	for (const label of labels) while (!label.startsWith(shared)) shared = shared.slice(0, -1);
	const cut = Math.max(shared.lastIndexOf("-"), shared.lastIndexOf("_"), shared.lastIndexOf(" ")) + 1;
	if (cut === 0 || labels.some((label) => label.length === cut)) return labels;
	return labels.map((label) => label.slice(cut));
}
/** The first line of a failure's message. */
function firstLine(test) {
	return test.message?.split("\n")[0] || "Test failed";
}
/**
* Failed tests. In labeled reports, a test's failures merge into one group,
* with a variant per distinct first message line: a version or an address in
* the message doesn't split the test. Reports without a label keep a group
* per failure.
*/
function groupFailures(reports) {
	const groups = [];
	const byName = /* @__PURE__ */ new Map();
	for (const report of reports) for (const test of report.cases) {
		if (test.status !== "failure") continue;
		const { label } = report;
		if (label === void 0) {
			groups.push({
				test,
				labels: [],
				variants: [{
					test,
					labels: []
				}]
			});
			continue;
		}
		let group = byName.get(test.name);
		if (!group) {
			group = {
				test,
				labels: [],
				variants: []
			};
			byName.set(test.name, group);
			groups.push(group);
		}
		if (!group.labels.includes(label)) group.labels.push(label);
		const variant = group.variants.find((v) => firstLine(v.test) === firstLine(test));
		if (!variant) group.variants.push({
			test,
			labels: [label]
		});
		else if (!variant.labels.includes(label)) variant.labels.push(label);
	}
	return groups;
}
/** ` [3.11, 3.12]` after a failure that has labels. */
function labelSuffix(labels) {
	return labels.length ? ` [${labels.join(", ")}]` : "";
}
/** The annotation message: the jobs before each distinct message. */
function annotationMessage(group) {
	if (group.variants.length === 1) return (group.labels.length ? `[${group.labels.join(", ")}] ` : "") + firstLine(group.test);
	return group.variants.map((v) => `[${v.labels.join(", ")}] ${firstLine(v.test)}`).join("\n");
}
function buildJUnitFragment(reports, options) {
	const cases = reports.flatMap((r) => r.cases);
	const count = (status) => cases.filter((c) => c.status === status).length;
	const failed = cases.filter((c) => c.status === "failure");
	const groups = groupFailures(reports);
	const flaky = cases.filter((c) => c.flaky).length;
	const errors = options.errors ?? [];
	const shown = groups.slice(0, Math.max(0, options.maxFailures));
	const summary = [
		`${count("success")} passed`,
		`${failed.length} failed`,
		`${count("skipped")} skipped`,
		...flaky ? [`${flaky} flaky`] : [],
		formatDuration(reports.reduce((sum, r) => sum + r.time, 0))
	].join(" · ");
	const details = [];
	const labeled = reports.filter((r) => r.label !== void 0);
	if (labeled.length > 1) {
		details.push("| Job | Passed | Failed | Skipped | Time |", "| --- | --- | --- | --- | --- |");
		for (const report of labeled) {
			const n = (status) => report.cases.filter((c) => c.status === status).length;
			details.push(`| ${report.label} | ${n("success")} | ${n("failure")} | ${n("skipped")} | ${formatDuration(report.time)} |`);
		}
		details.push("");
	}
	for (const group of shown) {
		const { test } = group;
		const where = test.file ? ` (\`${test.file}${test.line ? `:${test.line}` : ""}\`)` : "";
		details.push(`#### \`${test.name}\`${where}${labelSuffix(group.labels)}`, "");
		for (const variant of group.variants) {
			if (group.variants.length > 1) details.push(`${variant.labels.join(", ")}:`, "");
			details.push(codeBlock(variant.test.text || variant.test.message || "failed", "text"), "");
			if (variant.test.output) details.push("Output:", "", codeBlock(variant.test.output, "text"), "");
		}
	}
	if (groups.length > shown.length) details.push(`…and ${groups.length - shown.length} more failed tests.`, "");
	for (const error of errors) details.push(`Couldn't read ${error}`, "");
	let status = "success";
	if (failed.length || errors.length) status = "failure";
	else if (cases.length === 0) status = "neutral";
	else if (count("skipped") === cases.length) status = "skipped";
	return {
		version: 1,
		id: options.id,
		title: options.title,
		status,
		sha: options.sha,
		summary: cases.length || !errors.length ? summary : `Couldn't read ${errors.length} report(s)`,
		itemsSummary: plural(shown.length, "failed test"),
		items: shown.map((group) => ({
			name: group.test.name + labelSuffix(group.labels),
			status: "failure",
			note: group.variants.length > 1 ? `${group.variants.length} different messages, such as: ${firstLine(group.test).slice(0, 100)}` : group.test.message?.split("\n")[0]?.slice(0, 120)
		})),
		details: details.join("\n").trim() || void 0,
		runUrl: options.runUrl,
		order: options.order
	};
}
async function main() {
	const id = getInput("id") || "tests";
	const order = getInput("order");
	const ifNoFiles = parseIfNoFiles(getInput("if-no-files"));
	const maxFailures = Number(getInput("max-failures") || "20");
	if (!Number.isInteger(maxFailures) || maxFailures < 0) throw new Error(`max-failures must be a whole number, got "${getInput("max-failures")}"`);
	const patterns = getInput("files");
	const files = await findFiles(patterns);
	const base = {
		id,
		title: getInput("title") || id,
		maxFailures
	};
	const meta = {
		sha: headSha(),
		runUrl: runUrl(),
		order: order ? Number(order) : void 0
	};
	if (files.length === 0) {
		const message = `No test reports match ${patterns.trim().split("\n").join(", ")}`;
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
			summary: "No test reports found",
			details: `${message}. Did the tests run?`
		};
		setOutput("fragment", await writeFragment(fragmentDir(getInput("fragment-dir")), fragment));
		setOutput("result", fragment.status);
		if (ifNoFiles === "error") setFailed(message);
		else warning(message);
		return;
	}
	const template = getInput("label");
	const labels = template ? trimSharedPrefix(files.map((file) => reportLabel(template, file))) : [];
	const reports = [];
	const errors = [];
	for (const [i, file] of files.entries()) {
		const name = relative(process.cwd(), file);
		try {
			reports.push({
				...parseJUnit(await readFile(file, "utf8")),
				label: labels[i]
			});
		} catch (error) {
			errors.push(`\`${name}\`: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	const fragment = buildJUnitFragment(reports, {
		...base,
		...meta,
		errors
	});
	const failed = reports.flatMap((r) => r.cases).filter((c) => c.status === "failure");
	if (getBooleanInput("annotate")) {
		const groups = groupFailures(reports);
		const annotations = groups.flatMap((group) => group.test.file ? [{
			message: annotationMessage(group),
			properties: {
				title: group.test.name,
				file: group.test.file,
				startLine: group.test.line
			}
		}] : []);
		addAnnotations("error", annotations, (left) => `${plural(left, "more failed test")} without annotations. The ${fragment.title} section has the details.`, groups.length);
	}
	const file = await writeFragment(fragmentDir(getInput("fragment-dir")), fragment);
	info(`${fragment.title}: ${fragment.summary}`);
	setOutput("result", fragment.status);
	setOutput("fragment", file);
	setOutput("failed", String(failed.length));
	if (errors.length) setFailed(`Couldn't read ${errors.length} test report(s): ${errors.join("; ")}`);
	else if (failed.length && getBooleanInput("fail-on-failure")) setFailed(`${failed.length} test(s) failed (${fragment.summary})`);
}
export { annotationMessage, buildJUnitFragment, formatDuration, groupFailures, main, parseJUnit, reportLabel, trimSharedPrefix };
