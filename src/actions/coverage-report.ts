import * as core from "@actions/core";
import { XMLParser } from "fast-xml-parser";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, normalize, relative, resolve } from "node:path";
import { changedLines, repoRoot, type ChangedLines } from "../lib/diff.ts";
import { fragmentDir, writeFragment, type Fragment, type Status } from "../lib/fragment.ts";
import { headSha, runUrl } from "../lib/github-env.ts";
import { plural } from "../lib/render.ts";
import { findFiles, parseIfNoFiles } from "../lib/reports.ts";

/** Branch coverage of one line. */
export interface LineBranches {
  covered: number;
  total: number;
  /**
   * The missed branches, when the report names them: LCOV by block and branch,
   * coverage.py's Cobertura by the line each branch jumps to. Names from two
   * reports of the same kind can be compared, so a merge keeps a branch missed
   * only when every report missed it.
   */
  missed?: { kind: "lcov" | "cobertura"; names: Set<string> };
}

export interface FileCoverage {
  /** Hits per line, for lines the report has data for. */
  lines: Map<number, number>;
  /** Branch coverage per line. */
  branches: Map<number, LineBranches>;
}

/** Coverage per file, by path from the repository root. */
export type Coverage = Map<string, FileCoverage>;

/** Turns a report's path candidates into a path from the repository root. */
export type PathResolver = (candidates: string[]) => string;

/**
 * Picks the first candidate that exists. Relative paths are tried from the
 * working directory, then from the root. Without a match, an absolute path
 * under the root is made relative, and anything else is kept as written.
 */
export function pathResolver(
  root: string,
  exists: (path: string) => boolean = existsSync,
): PathResolver {
  const fromRoot = (abs: string) => relative(root, abs).split("\\").join("/");
  const inRoot = (abs: string) => !fromRoot(abs).startsWith("..") && !isAbsolute(fromRoot(abs));
  return (candidates) => {
    for (const candidate of candidates) {
      const options = isAbsolute(candidate)
        ? [candidate]
        : [resolve(candidate), join(root, candidate)];
      const found = options.find((abs) => inRoot(abs) && exists(abs));
      if (found) return fromRoot(found);
    }
    for (const candidate of candidates) {
      if (!isAbsolute(candidate)) return normalize(candidate).split("\\").join("/");
      if (inRoot(candidate)) return fromRoot(candidate);
    }
    return candidates[0] ?? "";
  };
}

function fileCoverage(coverage: Coverage, path: string): FileCoverage {
  let file = coverage.get(path);
  if (!file) {
    file = { lines: new Map(), branches: new Map() };
    coverage.set(path, file);
  }
  return file;
}

type Node = Record<string, unknown>;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  parseTagValue: false,
  parseAttributeValue: false,
  isArray: (name) => ["source", "package", "class", "line"].includes(name),
});

function nodes(value: unknown): Node[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => (typeof v === "object" && v !== null ? (v as Node) : { "#text": v }));
}

/** An attribute or text value; anything else, such as a nested element, reads as "". */
function str(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function child(node: Node | undefined, name: string): Node | undefined {
  const value = node?.[name];
  return typeof value === "object" && value !== null ? (value as Node) : undefined;
}

/** Cobertura XML, as written by coverage.py, Vitest, Jest, coverlet and others. */
export function parseCobertura(xml: string, resolvePath: PathResolver): Coverage {
  const root = child(parser.parse(xml) as Node, "coverage");
  if (!root) throw new Error("no <coverage> root element");
  const sources = nodes(child(root, "sources")?.source)
    .map((s) => str(s["#text"]).trim())
    .filter(Boolean);
  // coverage.py names the missed branches. Vitest and others give counts only.
  const namesBranches = xml.includes("missing-branches=");
  const coverage: Coverage = new Map();
  for (const pkg of nodes(child(root, "packages")?.package)) {
    for (const cls of nodes(child(pkg, "classes")?.class)) {
      const filename = str(cls["@filename"]);
      if (!filename) continue;
      const file = fileCoverage(
        coverage,
        resolvePath([...sources.map((source) => join(source, filename)), filename]),
      );
      // Only the class's own <lines>: Vitest repeats lines under each method.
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
            ...(namesBranches
              ? {
                  missed: {
                    kind: "cobertura",
                    names: new Set(
                      missing
                        .split(",")
                        .map((m) => m.trim())
                        .filter(Boolean),
                    ),
                  },
                }
              : {}),
          });
        }
      }
    }
  }
  return coverage;
}

/** LCOV, as written by Vitest, Jest, c8, coverage.py, `cargo llvm-cov` and `lcov`. */
export function parseLcov(text: string, resolvePath: PathResolver): Coverage {
  const coverage: Coverage = new Map();
  let file: FileCoverage | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const colon = line.indexOf(":");
    const key = colon === -1 ? line : line.slice(0, colon);
    const value = line.slice(colon + 1);
    if (key === "SF") {
      file = fileCoverage(coverage, resolvePath([value]));
    } else if (key === "end_of_record") {
      file = undefined;
    } else if (file && key === "DA") {
      const [number, hits] = value.split(",").map(Number);
      if (Number.isInteger(number)) {
        file.lines.set(number!, (file.lines.get(number!) ?? 0) + (hits || 0));
      }
    } else if (file && key === "BRDA") {
      const parts = value.split(",");
      const number = Number(parts[0]);
      const taken = parts.at(-1);
      if (!Number.isInteger(number)) continue;
      const branch = file.branches.get(number) ?? {
        covered: 0,
        total: 0,
        missed: { kind: "lcov", names: new Set<string>() },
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

export type Format = "cobertura" | "lcov";

/** Cobertura when the report is XML, otherwise LCOV. */
export function reportFormat(text: string): Format {
  return text.trimStart().startsWith("<") ? "cobertura" : "lcov";
}

export function parseCoverage(text: string, resolvePath: PathResolver): Coverage {
  return reportFormat(text) === "cobertura"
    ? parseCobertura(text, resolvePath)
    : parseLcov(text, resolvePath);
}

/**
 * Merges two reports' branch coverage of a line. With named missed branches of
 * the same kind, a branch stays missed only when both missed it. Otherwise the
 * better count wins, which can be lower than the truth when the reports took
 * different branches.
 */
export function mergeBranches(a: LineBranches | undefined, b: LineBranches): LineBranches {
  if (!a) return { ...b, missed: b.missed && { ...b.missed, names: new Set(b.missed.names) } };
  if (a.missed && b.missed && a.missed.kind === b.missed.kind && a.total === b.total) {
    const names = new Set([...a.missed.names].filter((name) => b.missed!.names.has(name)));
    return {
      covered: a.total - names.size,
      total: a.total,
      missed: { kind: a.missed.kind, names },
    };
  }
  return { covered: Math.max(a.covered, b.covered), total: Math.max(a.total, b.total) };
}

/** Adds `from` to `into`: hits add up, and branches merge with `mergeBranches`. */
export function mergeCoverage(into: Coverage, from: Coverage): Coverage {
  for (const [path, source] of from) {
    const target = fileCoverage(into, path);
    for (const [line, hits] of source.lines) {
      target.lines.set(line, (target.lines.get(line) ?? 0) + hits);
    }
    for (const [line, branch] of source.branches) {
      target.branches.set(line, mergeBranches(target.branches.get(line), branch));
    }
  }
  return into;
}

/** Whether the report names its missed branches, which LCOV and coverage.py's Cobertura do. */
function namesBranches(coverage: Coverage): boolean {
  for (const file of coverage.values()) {
    for (const branch of file.branches.values()) if (branch.missed) return true;
  }
  return false;
}

/**
 * Merges reports in groups: those that name their missed branches by format,
 * where the names compare, and those with counts only. The groups then merge
 * by the higher count. That way the result doesn't depend on the order of the
 * reports.
 */
export function mergeReports(reports: Array<{ format: Format; coverage: Coverage }>): Coverage {
  const groups = new Map<string, Coverage>();
  for (const { format, coverage } of reports) {
    const group = namesBranches(coverage) ? format : "counts";
    groups.set(group, mergeCoverage(groups.get(group) ?? new Map(), coverage));
  }
  const merged: Coverage = new Map();
  for (const group of ["cobertura", "lcov", "counts"]) {
    const coverage = groups.get(group);
    if (coverage) mergeCoverage(merged, coverage);
  }
  return merged;
}

export interface Ratio {
  covered: number;
  total: number;
}

export function lineRatio(files: Iterable<FileCoverage>): Ratio {
  const ratio = { covered: 0, total: 0 };
  for (const file of files) {
    for (const hits of file.lines.values()) {
      ratio.total++;
      if (hits > 0) ratio.covered++;
    }
  }
  return ratio;
}

export function branchRatio(files: Iterable<FileCoverage>): Ratio {
  const ratio = { covered: 0, total: 0 };
  for (const file of files) {
    for (const branch of file.branches.values()) {
      ratio.covered += branch.covered;
      ratio.total += branch.total;
    }
  }
  return ratio;
}

/** The percentage with one decimal, or undefined without data. */
export function percent(ratio: Ratio): number | undefined {
  if (ratio.total === 0) return undefined;
  return Math.floor((ratio.covered / ratio.total) * 1000) / 10;
}

function formatPercent(value: number): string {
  return `${Number.isInteger(value) ? value : value.toFixed(1)}%`;
}

export interface ChangedFile {
  path: string;
  /** Changed lines the report has data for. */
  changed: Ratio;
  /** Uncovered changed lines, as runs that no covered line interrupts. */
  uncovered: Array<[number, number]>;
  file: FileCoverage;
}

/** Coverage of each changed file's changed lines. Lines without coverage data don't count. */
export function changedFileCoverage(coverage: Coverage, changes: ChangedLines): ChangedFile[] {
  const result: ChangedFile[] = [];
  for (const [path, lines] of changes.files) {
    const file = coverage.get(path);
    if (!file) continue;
    const coverable = [...lines].filter((n) => file.lines.has(n)).sort((a, b) => a - b);
    if (coverable.length === 0) continue;
    const uncovered: Array<[number, number]> = [];
    let run: [number, number] | undefined;
    for (const n of coverable) {
      if (file.lines.get(n)! > 0) {
        run = undefined;
      } else if (run) {
        run[1] = n;
      } else {
        run = [n, n];
        uncovered.push(run);
      }
    }
    const missed = coverable.filter((n) => file.lines.get(n) === 0).length;
    result.push({
      path,
      changed: { covered: coverable.length - missed, total: coverable.length },
      uncovered,
      file,
    });
  }
  return result.sort((a, b) => a.path.localeCompare(b.path));
}

export function formatRanges(ranges: Array<[number, number]>): string {
  return ranges.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(", ");
}

const MAX_ITEMS = 50;

export interface CoverageOptions {
  id: string;
  title: string;
  minCoverage?: number;
  minDiffCoverage?: number;
  sha?: string;
  runUrl?: string;
  order?: number;
}

export interface CoverageResult {
  fragment: Fragment;
  /** Line coverage of the whole report. */
  coverage?: number;
  /** Line coverage of the changed lines, when there are any. */
  diffCoverage?: number;
  /** Thresholds that were missed. */
  missed: string[];
  changedFiles: ChangedFile[];
}

export function buildCoverageResult(
  coverage: Coverage,
  changes: ChangedLines | undefined,
  options: CoverageOptions,
): CoverageResult {
  const total = percent(lineRatio(coverage.values()));
  const branches = percent(branchRatio(coverage.values()));
  const changedFiles = changes ? changedFileCoverage(coverage, changes) : [];
  const changed = changedFiles.reduce(
    (sum, f) => ({ covered: sum.covered + f.changed.covered, total: sum.total + f.changed.total }),
    { covered: 0, total: 0 },
  );
  const diffCoverage = percent(changed);

  const missed: string[] = [];
  if (options.minCoverage !== undefined && total !== undefined && total < options.minCoverage) {
    missed.push(
      `line coverage ${formatPercent(total)} is below ${formatPercent(options.minCoverage)}`,
    );
  }
  if (
    options.minDiffCoverage !== undefined &&
    diffCoverage !== undefined &&
    diffCoverage < options.minDiffCoverage
  ) {
    missed.push(
      `changed-line coverage ${formatPercent(diffCoverage)} is below ${formatPercent(options.minDiffCoverage)}`,
    );
  }

  const minimum = (value: number | undefined) =>
    value === undefined ? "" : ` (minimum ${formatPercent(value)})`;
  const summary = [
    total === undefined
      ? "no coverage data"
      : `${formatPercent(total)} lines${minimum(options.minCoverage)}`,
    ...(branches === undefined ? [] : [`${formatPercent(branches)} branches`]),
    ...(changes
      ? [
          diffCoverage === undefined
            ? "no changed lines to cover"
            : `${changed.covered}/${changed.total} changed lines covered` +
              (options.minDiffCoverage === undefined
                ? ""
                : ` (${formatPercent(diffCoverage)}, minimum ${formatPercent(options.minDiffCoverage)})`),
        ]
      : []),
  ].join(" · ");

  let status: Status = "success";
  if (missed.length) status = "failure";
  else if (total === undefined || (changes && changed.total === 0)) status = "neutral";

  const shown = changedFiles.slice(0, MAX_ITEMS);
  const details: string[] = [];
  if (missed.length) {
    details.push(...missed.map((m) => `- **Below the minimum:** ${m}`), "");
  }
  if (changedFiles.length) {
    details.push(
      `Changed files, compared with \`${changes!.base}\`:`,
      "",
      "| File | Lines | Changed lines |",
      "| --- | --- | --- |",
    );
    for (const f of changedFiles) {
      const fileTotal = percent(lineRatio([f.file]));
      details.push(
        `| \`${f.path}\` | ${fileTotal === undefined ? "–" : formatPercent(fileTotal)} | ${f.changed.covered}/${f.changed.total} |`,
      );
    }
  }

  const fragment: Fragment = {
    version: 1,
    id: options.id,
    title: options.title,
    status,
    sha: options.sha,
    summary,
    ...(shown.length
      ? {
          itemsSummary: plural(changedFiles.length, "changed file"),
          items: shown.map((f) => ({
            name: f.path,
            status:
              f.uncovered.length === 0 ? "success" : status === "failure" ? "failure" : "neutral",
            note:
              `${f.changed.covered}/${f.changed.total} changed lines` +
              (f.uncovered.length ? ` · not covered: ${formatRanges(f.uncovered)}` : ""),
          })),
        }
      : {}),
    details: details.join("\n").trim() || undefined,
    ...(missed.length ? { detailsOpen: true } : {}),
    runUrl: options.runUrl,
    order: options.order,
  };
  return { fragment, coverage: total, diffCoverage, missed, changedFiles };
}

/** GitHub keeps this many warning annotations per step and drops the rest. */
const MAX_ANNOTATIONS = 10;

/**
 * Warns on each run of uncovered changed lines. Past GitHub's limit, the last
 * warning also says how many runs it left out.
 */
export function annotateUncovered(files: ChangedFile[]): void {
  const runs = files.flatMap((f) =>
    f.uncovered.map(([start, end]) => ({ path: f.path, start, end })),
  );
  const shown = runs.slice(0, MAX_ANNOTATIONS);
  const left = runs.length - shown.length;
  shown.forEach(({ path, start, end }, i) => {
    const message =
      start === end
        ? `Line ${start} isn't covered by tests.`
        : `Lines ${start}–${end} aren't covered by tests.`;
    // The last warning also counts the runs left out, so all of them stay in the diff.
    const more =
      left && i === shown.length - 1
        ? ` ${plural(left, "more uncovered run")} of changed lines, without annotations. The coverage section lists them all.`
        : "";
    core.warning(message + more, {
      title: "Not covered",
      file: path,
      startLine: start,
      endLine: end,
    });
  });
}

function percentInput(name: string): number | undefined {
  const value = core.getInput(name).trim().replace(/%$/, "");
  if (!value) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 100) {
    throw new Error(`${name} must be a percentage from 0 to 100, got "${value}"`);
  }
  return number;
}

export async function main(): Promise<void> {
  const id = core.getInput("id") || "coverage";
  const order = core.getInput("order");
  const ifNoFiles = parseIfNoFiles(core.getInput("if-no-files"));
  const minCoverage = percentInput("min-coverage");
  const minDiffCoverage = percentInput("min-diff-coverage");
  const patterns = core.getInput("files");
  const files = await findFiles(patterns);
  const base = { id, title: core.getInput("title") || id };
  const meta = { sha: headSha(), runUrl: runUrl(), order: order ? Number(order) : undefined };
  const dir = fragmentDir(core.getInput("fragment-dir"));

  if (files.length === 0) {
    const message = `No coverage reports match ${patterns.trim().split("\n").join(", ")}`;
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
      summary: "No coverage report found",
      details: `${message}. Did the tests run with coverage?`,
    };
    core.setOutput("fragment", await writeFragment(dir, fragment));
    core.setOutput("result", fragment.status);
    if (ifNoFiles === "error") core.setFailed(message);
    else core.warning(message);
    return;
  }

  const root = (await repoRoot()) ?? process.cwd();
  const resolvePath = pathResolver(root);
  const reports: Array<{ format: Format; coverage: Coverage }> = [];
  for (const file of files) {
    try {
      const text = await readFile(file, "utf8");
      reports.push({ format: reportFormat(text), coverage: parseCoverage(text, resolvePath) });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Couldn't read ${relative(process.cwd(), file)}: ${reason}`);
    }
  }
  const coverage = mergeReports(reports);

  let changes: ChangedLines | undefined;
  try {
    changes = await changedLines(core.getInput("base") || undefined);
  } catch (error) {
    core.warning(
      `Changed lines skipped: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!changes) core.info("No base to compare with: reporting total coverage only.");

  const result = buildCoverageResult(coverage, changes, {
    ...base,
    ...meta,
    minCoverage,
    minDiffCoverage,
  });
  if (core.getBooleanInput("annotate")) annotateUncovered(result.changedFiles);

  const file = await writeFragment(dir, result.fragment);
  core.info(`${result.fragment.title}: ${result.fragment.summary}`);
  core.setOutput("result", result.fragment.status);
  core.setOutput("fragment", file);
  core.setOutput("coverage", result.coverage === undefined ? "" : String(result.coverage));
  core.setOutput(
    "diff-coverage",
    result.diffCoverage === undefined ? "" : String(result.diffCoverage),
  );
  if (result.missed.length && core.getBooleanInput("fail-on-threshold")) {
    core.setFailed(`Coverage below the minimum: ${result.missed.join("; ")}`);
  }
}
