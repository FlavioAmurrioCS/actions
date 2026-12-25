import * as core from "@actions/core";
import { getExecOutput } from "@actions/exec";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";

/** Prints the version of the distribution named in argv[1]. */
const METADATA_SCRIPT = "import importlib.metadata as m, sys; print(m.version(sys.argv[1]))";

/**
 * A version as Python's normalization writes it, for the parts these projects use: no leading
 * `v` and no leading zeros in a number, so `v2026.01.05` and `2026.1.5` compare equal.
 */
export function normalizeVersion(version: string): string {
  return version
    .trim()
    .toLowerCase()
    .replace(/^v/, "")
    .replace(/\d+/g, (n) => n.replace(/^0+(?=\d)/, ""));
}

/** The last word a `--version` printed, such as `1.2.3` from `yurt 1.2.3`. */
export function lastWord(output: string): string {
  return output.trim().split(/\s+/).pop() ?? "";
}

/** The wheels and source archives in `dir`, sorted. */
export function findDistributions(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    throw new Error(`dist-dir ${dir} doesn't exist. Build the distributions first, with uv build.`);
  }
  const found = names.filter((name) => name.endsWith(".whl") || name.endsWith(".tar.gz")).sort();
  if (found.length === 0) {
    throw new Error(`dist-dir ${dir} has no .whl or .tar.gz files.`);
  }
  return found.map((name) => join(dir, name));
}

/** The project's name and version, from `uv version` in the working directory. */
async function project(): Promise<{ name: string; version: string }> {
  const result = await getExecOutput("uv", ["version", "--output-format", "json"], {
    silent: true,
    ignoreReturnCode: true,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `uv version failed, so set version and package: ${result.stderr.trim() || result.stdout.trim()}`,
    );
  }
  const parsed = JSON.parse(result.stdout) as { package_name: string; version: string };
  return { name: parsed.package_name, version: parsed.version };
}

export interface Check {
  dist: string;
  reported?: string;
  error?: string;
}

/** Installs `dist` in a clean environment and reads the version it reports. */
export async function check(dist: string, command: string, pkg: string): Promise<Check> {
  // An absolute path, so uv reads it as a file and not as a requirement.
  const path = resolve(dist);
  const [tool, args] = command
    ? ["uvx", ["--isolated", "--from", path, command, "--version"]]
    : [
        "uv",
        ["run", "--isolated", "--no-project", "--with", path, "python", "-c", METADATA_SCRIPT, pkg],
      ];
  const result = await getExecOutput(tool, args, { silent: true, ignoreReturnCode: true });
  if (result.exitCode !== 0) {
    const detail = (result.stderr.trim() || result.stdout.trim()).split("\n").slice(-5).join("\n");
    return { dist, error: `${tool} exited with ${result.exitCode}:\n${detail}` };
  }
  return { dist, reported: command ? lastWord(result.stdout) : result.stdout.trim() };
}

export async function main(): Promise<void> {
  const command = core.getInput("command").trim();
  const dists = findDistributions(core.getInput("dist-dir").trim() || "dist");
  let version = core.getInput("version").trim();
  let pkg = core.getInput("package").trim();
  if (!version || (!command && !pkg)) {
    const found = await project();
    version ||= found.version;
    pkg ||= found.name;
  }
  const want = normalizeVersion(version);
  const what = command ? `${command} --version` : `the metadata of ${pkg}`;
  core.info(`Expecting ${want} from ${what}.`);

  const rows: string[][] = [];
  let failed = 0;
  for (const dist of dists) {
    const result = await check(dist, command, pkg);
    let status = "✅";
    if (result.error) {
      failed++;
      status = "❌ failed to run";
      core.error(`${dist}: ${result.error}`);
    } else if (normalizeVersion(result.reported ?? "") !== want) {
      failed++;
      status = `❌ expected ${want}`;
      core.error(`${dist} reported ${result.reported}, expected ${want}.`);
    } else {
      core.info(`${dist}: ${result.reported}`);
    }
    rows.push([dist, result.reported ?? "", status]);
  }

  await core.summary
    .addHeading("Distributions", 3)
    .addRaw(
      command
        ? `Ran <code>${command} --version</code> from each, in a clean environment.`
        : `Read the version of <code>${pkg}</code> from each, in a clean environment.`,
      true,
    )
    .addTable([
      [
        { data: "Distribution", header: true },
        { data: "Reported", header: true },
        { data: "Result", header: true },
      ],
      ...rows,
    ])
    .write();

  if (failed > 0) {
    throw new Error(`${failed} of ${dists.length} distributions didn't report ${want}.`);
  }
}
