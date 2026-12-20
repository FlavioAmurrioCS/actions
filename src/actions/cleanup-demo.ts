import * as core from "@actions/core";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function pre(): void {
  core.saveState("started-at", String(Date.now()));
  core.info("pre: recorded start time");
}

export async function main(): Promise<void> {
  const dir = await mkdtemp(join(process.env.RUNNER_TEMP || tmpdir(), "cleanup-demo-"));
  const file = join(dir, "scratch.txt");
  await writeFile(file, core.getInput("content") || "temporary data\n");
  core.saveState("dir", dir);
  core.setOutput("path", file);
  core.info(`main: created ${file}`);
}

export async function post(): Promise<void> {
  const dir = core.getState("dir");
  if (dir) {
    await rm(dir, { recursive: true, force: true });
    core.info(`post: removed ${dir}`);
  } else {
    core.info("post: nothing to clean up");
  }
  const startedAt = Number(core.getState("started-at"));
  if (startedAt) {
    core.info(`post: ${((Date.now() - startedAt) / 1000).toFixed(1)}s since pre`);
  }
}
