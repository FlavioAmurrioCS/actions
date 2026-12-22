import { a as info, c as setFailed, d as warning, i as getInput, l as setOutput, n as error, r as getBooleanInput } from "./core.js";
import { o as create, t as XMLParser } from "./XMLParser.js";
import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import { i as writeFragment, n as fragmentDir } from "./fragment.js";
import { n as headSha, r as runUrl, t as codeBlock } from "./github-env.js";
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
function buildJUnitFragment(reports, options) {
	const cases = reports.flatMap((r) => r.cases);
	const count = (status) => cases.filter((c) => c.status === status).length;
	const failed = cases.filter((c) => c.status === "failure");
	const flaky = cases.filter((c) => c.flaky).length;
	const errors = options.errors ?? [];
	const shown = failed.slice(0, Math.max(0, options.maxFailures));
	const summary = [
		`${count("success")} passed`,
		`${failed.length} failed`,
		`${count("skipped")} skipped`,
		...flaky ? [`${flaky} flaky`] : [],
		formatDuration(reports.reduce((sum, r) => sum + r.time, 0))
	].join(" · ");
	const details = [];
	for (const test of shown) {
		const where = test.file ? ` (\`${test.file}${test.line ? `:${test.line}` : ""}\`)` : "";
		details.push(`#### \`${test.name}\`${where}`, "");
		details.push(codeBlock(test.text || test.message || "failed", "text"), "");
		if (test.output) details.push("Output:", "", codeBlock(test.output, "text"), "");
	}
	if (failed.length > shown.length) details.push(`…and ${failed.length - shown.length} more failed tests.`, "");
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
		items: shown.map((test) => ({
			name: test.name,
			status: "failure",
			note: test.message?.split("\n")[0]?.slice(0, 120)
		})),
		details: details.join("\n").trim() || void 0,
		runUrl: options.runUrl,
		order: options.order
	};
}
const NO_FILES = [
	"warn",
	"error",
	"ignore"
];
async function main() {
	const id = getInput("id") || "tests";
	const order = getInput("order");
	const ifNoFiles = getInput("if-no-files") || "warn";
	if (!NO_FILES.includes(ifNoFiles)) throw new Error(`Unknown if-no-files "${ifNoFiles}". Use warn, error or ignore.`);
	const maxFailures = Number(getInput("max-failures") || "20");
	if (!Number.isInteger(maxFailures) || maxFailures < 0) throw new Error(`max-failures must be a whole number, got "${getInput("max-failures")}"`);
	const patterns = getInput("files");
	if (!patterns.trim()) throw new Error("files is required: the JUnit XML reports to read.");
	const files = (await (await create(patterns, { matchDirectories: false })).glob()).sort();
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
	const reports = [];
	const errors = [];
	for (const file of files) {
		const name = relative(process.cwd(), file);
		try {
			reports.push(parseJUnit(await readFile(file, "utf8")));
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
	const annotate = getBooleanInput("annotate");
	for (const test of annotate ? failed.slice(0, maxFailures) : []) {
		if (!test.file) continue;
		error(test.message?.split("\n")[0] || "Test failed", {
			title: test.name,
			file: test.file,
			startLine: test.line
		});
	}
	const file = await writeFragment(fragmentDir(getInput("fragment-dir")), fragment);
	info(`${fragment.title}: ${fragment.summary}`);
	setOutput("result", fragment.status);
	setOutput("fragment", file);
	setOutput("failed", String(failed.length));
	if (errors.length) setFailed(`Couldn't read ${errors.length} test report(s): ${errors.join("; ")}`);
	else if (failed.length && getBooleanInput("fail-on-failure")) setFailed(`${failed.length} test(s) failed (${fragment.summary})`);
}
export { buildJUnitFragment, formatDuration, main, parseJUnit };
