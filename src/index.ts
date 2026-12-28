import * as core from "@actions/core";

export type Phase = "pre" | "main" | "post";

export type ActionModule = Partial<Record<Phase, () => Promise<void> | void>>;

/**
 * Every action, loaded lazily so each one ends up in its own chunk and a run
 * only loads the code of the action it executes.
 */
const registry: Record<string, () => Promise<ActionModule>> = {
  changie: () => import("./actions/changie.ts"),
  "coverage-report": () => import("./actions/coverage-report.ts"),
  "junit-report": () => import("./actions/junit-report.ts"),
  "pre-commit": () => import("./actions/pre-commit.ts"),
  "push-to-pr": () => import("./actions/push-to-pr.ts"),
  "python-dist-check": () => import("./actions/python-dist-check.ts"),
  release: () => import("./actions/release.ts"),
  "release-comments": () => import("./actions/release-comments.ts"),
  "sticky-comment": () => import("./actions/sticky-comment.ts"),
  "sticky-pr": () => import("./actions/sticky-pr.ts"),
  "sync-files": () => import("./actions/sync-files.ts"),
};

export const actionNames = Object.keys(registry);

/**
 * Entry point used by every `<action>/<phase>.js` shim, and public in the npm
 * package as `@flavioamurriocs/actions/run`. Reads the inputs from the
 * environment, and fails the step instead of throwing.
 */
export async function run(name: string, phase: Phase = "main"): Promise<void> {
  try {
    const load = registry[name];
    if (!load) {
      throw new Error(`Unknown action "${name}". Known actions: ${actionNames.join(", ")}`);
    }
    const handler = (await load())[phase];
    if (!handler) {
      throw new Error(`Action "${name}" has no "${phase}" step`);
    }
    await handler();
  } catch (error) {
    core.setFailed(error instanceof Error ? error.message : String(error));
  }
}
