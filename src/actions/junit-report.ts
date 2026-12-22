import * as core from "@actions/core";
import { XMLParser } from "fast-xml-parser";
import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import { fragmentDir, writeFragment, type Fragment, type Status } from "../lib/fragment.ts";
import { codeBlock, headSha, runUrl } from "../lib/github-env.ts";
import { addAnnotations } from "../lib/annotations.ts";
import { plural } from "../lib/render.ts";
import { findFiles, parseIfNoFiles } from "../lib/reports.ts";

export interface TestCase {
  /** `classname::name`, or the name alone when there's no class name. */
  name: string;
  status: Exclude<Status, "neutral">;
  /** Passed after a rerun (Surefire's `flakyFailure`, `flakyError`). */
  flaky: boolean;
  /** The failure or skip message. */
  message?: string;
  /** The failure's full text, such as a traceback. */
  text?: string;
  /** Captured `<system-out>` and `<system-err>`. */
  output?: string;
  /** Where the test failed, when the report says. */
  file?: string;
  line?: number;
}

export interface TestReport {
  cases: TestCase[];
  /** Seconds, from the root element when it has a time, otherwise the sum of the suites. */
  time: number;
}

type Node = Record<string, unknown>;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  textNodeName: "#text",
  // Keep values as strings: a test named "1e3" stays "1e3".
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  htmlEntities: true,
  isArray: (name) =>
    [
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
      "system-err",
    ].includes(name),
});

function nodes(value: unknown): Node[] {
  if (!Array.isArray(value)) return [];
  // An element with only text parses as a string, and `<skipped/>` as "".
  return value.map((v) =>
    typeof v === "object" && v !== null ? (v as Node) : { "#text": String(v) },
  );
}

function attr(node: Node, name: string): string | undefined {
  const value = node[`@${name}`];
  return typeof value === "string" ? value : undefined;
}

function text(node: Node): string {
  const value = node["#text"];
  return typeof value === "string" ? value : "";
}

function seconds(node: Node): number | undefined {
  const value = Number(attr(node, "time"));
  return Number.isFinite(value) ? value : undefined;
}

/** pytest adds a "--- Captured Out ---" banner to captured output. */
function capturedOutput(test: Node): string | undefined {
  const parts = [...nodes(test["system-out"]), ...nodes(test["system-err"])]
    .map((n) =>
      text(n)
        .replace(/^-+ Captured [^\n]* -+$/gm, "")
        .trim(),
    )
    .filter(Boolean);
  return parts.join("\n\n") || undefined;
}

/**
 * Files the failure could point at: the `file` attribute, or the class name
 * when it's a path (Vitest) or a dotted module (pytest's `tests.test_api`).
 */
function candidateFiles(test: Node): string[] {
  const files = new Set<string>();
  const file = attr(test, "file");
  if (file) files.add(file);
  const classname = attr(test, "classname") ?? "";
  if (/[/\\]|\.\w+$/.test(classname)) files.add(classname);
  const parts = classname.split(".");
  for (let i = parts.length; i > 0; i--) files.add(`${parts.slice(0, i).join("/")}.py`);
  return [...files];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The line a failure points at in the test's file: the first `file:line` in
 * its text, which is the frame in the test itself. Falls back to the `line`
 * attribute, which pytest writes 0-based.
 */
function failureLocation(
  test: Node,
  body: string,
  suite: string,
): { file?: string; line?: number } {
  for (const file of candidateFiles(test)) {
    const match = body.match(new RegExp(`(?:^|[\\s(])${escapeRegExp(file)}:(\\d+)`, "m"));
    if (match) return { file, line: Number(match[1]) };
  }
  const file = attr(test, "file");
  const line = Number(attr(test, "line"));
  if (!file) return {};
  if (!Number.isInteger(line)) return { file };
  return { file, line: suite === "pytest" ? line + 1 : line };
}

function testName(test: Node): string {
  const name = attr(test, "name") ?? "";
  const classname = attr(test, "classname") ?? "";
  // jest-junit repeats the name as the class name; Vitest names a file-level failure after the file.
  if (!classname || name === classname || name.startsWith(`${classname} `))
    return name || classname;
  return `${classname}::${name}`;
}

/**
 * pytest's node id, such as `tests/test_api.py::TestUser::test_name`, which
 * `pytest` accepts to rerun the test. Needs the test's file, to tell the module
 * from the class in `tests.test_api.TestUser`.
 */
function pytestNodeId(test: Node, file: string | undefined): string | undefined {
  if (!file?.endsWith(".py")) return undefined;
  const classname = attr(test, "classname") ?? "";
  const module = file.slice(0, -".py".length).replace(/[/\\]/g, ".");
  if (classname !== module && !classname.startsWith(`${module}.`)) return undefined;
  const classes = classname.slice(module.length).split(".").filter(Boolean);
  return [file, ...classes, attr(test, "name") ?? ""].join("::");
}

function parseCase(test: Node, suite: string): TestCase {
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
      // jest-junit writes no message: use the text's first line.
      message: attr(failure, "message") || body.split("\n")[0] || undefined,
      text: body || undefined,
      output,
      ...location,
    };
  }
  if (skipped) {
    return { name, status: "skipped", flaky, message: attr(skipped, "message") || undefined };
  }
  return { name, status: "success", flaky };
}

function collect(suite: Node, parentName: string, cases: TestCase[]): void {
  const name = attr(suite, "name") ?? parentName;
  for (const test of nodes(suite.testcase)) cases.push(parseCase(test, name));
  for (const child of nodes(suite.testsuite)) collect(child, name, cases);
}

/** Parses a JUnit XML report. Counts come from the test cases, not the suites' attributes. */
export function parseJUnit(xml: string): TestReport {
  const doc = parser.parse(xml) as Node;
  // An empty `<testsuites/>` parses as "": a report with no tests, not a missing root.
  const root = "testsuites" in doc ? nodes([doc.testsuites])[0] : undefined;
  const suites = root ? nodes(root.testsuite) : nodes(doc.testsuite);
  if (!root && suites.length === 0) {
    throw new Error("no <testsuites> or <testsuite> root element");
  }
  const cases: TestCase[] = [];
  for (const suite of suites) collect(suite, "", cases);
  const rootTime = root ? seconds(root) : undefined;
  const time =
    rootTime ??
    suites.reduce(
      (sum, suite) =>
        sum +
        (seconds(suite) ??
          nodes(suite.testcase).reduce((caseSum, test) => caseSum + (seconds(test) ?? 0), 0)),
      0,
    );
  return { cases, time };
}

export function formatDuration(totalSeconds: number): string {
  if (totalSeconds < 1) return `${Math.round(totalSeconds * 1000)}ms`;
  if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;
  const minutes = Math.floor(totalSeconds / 60);
  return `${minutes}m ${Math.round(totalSeconds - minutes * 60)}s`;
}

export interface ReportOptions {
  id: string;
  title: string;
  maxFailures: number;
  /** Reports that couldn't be read, with the reason. */
  errors?: string[];
  sha?: string;
  runUrl?: string;
  order?: number;
}

export function buildJUnitFragment(reports: TestReport[], options: ReportOptions): Fragment {
  const cases = reports.flatMap((r) => r.cases);
  const count = (status: TestCase["status"]) => cases.filter((c) => c.status === status).length;
  const failed = cases.filter((c) => c.status === "failure");
  const flaky = cases.filter((c) => c.flaky).length;
  const errors = options.errors ?? [];
  const shown = failed.slice(0, Math.max(0, options.maxFailures));

  const summary = [
    `${count("success")} passed`,
    `${failed.length} failed`,
    `${count("skipped")} skipped`,
    ...(flaky ? [`${flaky} flaky`] : []),
    formatDuration(reports.reduce((sum, r) => sum + r.time, 0)),
  ].join(" · ");

  const details: string[] = [];
  for (const test of shown) {
    const where = test.file ? ` (\`${test.file}${test.line ? `:${test.line}` : ""}\`)` : "";
    details.push(`#### \`${test.name}\`${where}`, "");
    details.push(codeBlock(test.text || test.message || "failed", "text"), "");
    if (test.output) details.push("Output:", "", codeBlock(test.output, "text"), "");
  }
  if (failed.length > shown.length) {
    details.push(`…and ${failed.length - shown.length} more failed tests.`, "");
  }
  for (const error of errors) details.push(`Couldn't read ${error}`, "");

  let status: Status = "success";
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
      note: test.message?.split("\n")[0]?.slice(0, 120),
    })),
    details: details.join("\n").trim() || undefined,
    runUrl: options.runUrl,
    order: options.order,
  };
}

export async function main(): Promise<void> {
  const id = core.getInput("id") || "tests";
  const order = core.getInput("order");
  const ifNoFiles = parseIfNoFiles(core.getInput("if-no-files"));
  const maxFailures = Number(core.getInput("max-failures") || "20");
  if (!Number.isInteger(maxFailures) || maxFailures < 0) {
    throw new Error(`max-failures must be a whole number, got "${core.getInput("max-failures")}"`);
  }

  const patterns = core.getInput("files");
  const files = await findFiles(patterns);

  const base = { id, title: core.getInput("title") || id, maxFailures };
  const meta = { sha: headSha(), runUrl: runUrl(), order: order ? Number(order) : undefined };

  if (files.length === 0) {
    const message = `No test reports match ${patterns.trim().split("\n").join(", ")}`;
    if (ifNoFiles === "ignore") {
      core.info(message);
      core.setOutput("result", "neutral");
      return;
    }
    const fragment: Fragment = {
      version: 1,
      ...base,
      ...meta,
      status: ifNoFiles === "error" ? "failure" : "neutral",
      summary: "No test reports found",
      details: `${message}. Did the tests run?`,
    };
    core.setOutput(
      "fragment",
      await writeFragment(fragmentDir(core.getInput("fragment-dir")), fragment),
    );
    core.setOutput("result", fragment.status);
    if (ifNoFiles === "error") core.setFailed(message);
    else core.warning(message);
    return;
  }

  const reports: TestReport[] = [];
  const errors: string[] = [];
  for (const file of files) {
    const name = relative(process.cwd(), file);
    try {
      reports.push(parseJUnit(await readFile(file, "utf8")));
    } catch (error) {
      errors.push(`\`${name}\`: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const fragment = buildJUnitFragment(reports, { ...base, ...meta, errors });
  const failed = reports.flatMap((r) => r.cases).filter((c) => c.status === "failure");
  // Off in all but one matrix job, or when the test runner annotates failures itself.
  const annotate = core.getBooleanInput("annotate");
  if (annotate) {
    // Failures without a file can't be annotated, but count among the ones left out.
    const annotations = failed.flatMap((test) =>
      test.file
        ? [
            {
              message: test.message?.split("\n")[0] || "Test failed",
              properties: { title: test.name, file: test.file, startLine: test.line },
            },
          ]
        : [],
    );
    addAnnotations(
      "error",
      annotations,
      (left) =>
        `${plural(left, "more failed test")} without annotations. The ${fragment.title} section has the details.`,
      failed.length,
    );
  }

  const file = await writeFragment(fragmentDir(core.getInput("fragment-dir")), fragment);
  core.info(`${fragment.title}: ${fragment.summary}`);
  core.setOutput("result", fragment.status);
  core.setOutput("fragment", file);
  core.setOutput("failed", String(failed.length));

  if (errors.length) {
    core.setFailed(`Couldn't read ${errors.length} test report(s): ${errors.join("; ")}`);
  } else if (failed.length && core.getBooleanInput("fail-on-failure")) {
    core.setFailed(`${failed.length} test(s) failed (${fragment.summary})`);
  }
}
