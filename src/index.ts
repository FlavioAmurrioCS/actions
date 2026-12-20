import * as core from "@actions/core";

export type Phase = "pre" | "main" | "post";

export type ActionModule = Partial<Record<Phase, () => Promise<void> | void>>;

/**
 * Every action, loaded lazily so each one ends up in its own chunk and a run
 * only loads the code of the action it executes.
 */
const registry: Record<string, () => Promise<ActionModule>> = {
  hello: () => import("./actions/hello.ts"),
  "cleanup-demo": () => import("./actions/cleanup-demo.ts"),
};

export const actionNames = Object.keys(registry);

/** Entry point used by every `<action>/<phase>.js` shim. */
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
