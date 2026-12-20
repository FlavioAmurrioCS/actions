import { existsSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const state = new Map<string, string>();
const inputs = new Map<string, string>();

vi.mock("@actions/core", () => ({
  getInput: vi.fn((name: string) => inputs.get(name) ?? ""),
  setOutput: vi.fn(),
  setFailed: vi.fn(),
  info: vi.fn(),
  saveState: vi.fn((name: string, value: string) => state.set(name, value)),
  getState: vi.fn((name: string) => state.get(name) ?? ""),
}));

const core = await import("@actions/core");
const { run } = await import("../src/index.ts");

beforeEach(() => {
  vi.clearAllMocks();
  state.clear();
  inputs.clear();
});

describe("hello", () => {
  it("greets World by default", async () => {
    await run("hello");
    expect(core.setOutput).toHaveBeenCalledWith("greeting", "Hello, World!");
    expect(core.setOutput).toHaveBeenCalledWith("time", expect.any(String));
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  it("greets the given name", async () => {
    inputs.set("who-to-greet", "Mona");
    await run("hello");
    expect(core.setOutput).toHaveBeenCalledWith("greeting", "Hello, Mona!");
  });
});

describe("cleanup-demo", () => {
  it("creates a file in main and removes it in post", async () => {
    await run("cleanup-demo", "pre");
    expect(state.get("started-at")).toMatch(/^\d+$/);

    await run("cleanup-demo", "main");
    const path = vi.mocked(core.setOutput).mock.calls.find(([k]) => k === "path")?.[1];
    expect(path).toBeTypeOf("string");
    expect(existsSync(path as string)).toBe(true);

    await run("cleanup-demo", "post");
    expect(existsSync(path as string)).toBe(false);
    expect(core.setFailed).not.toHaveBeenCalled();
  });
});

describe("run", () => {
  it("fails on an unknown action", async () => {
    await run("nope");
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('Unknown action "nope"'));
  });

  it("fails on a missing phase", async () => {
    await run("hello", "post");
    expect(core.setFailed).toHaveBeenCalledWith('Action "hello" has no "post" step');
  });
});
