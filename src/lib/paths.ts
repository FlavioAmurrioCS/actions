import { isAbsolute, normalize } from "node:path";

/** A path relative to `root`, refusing ones that leave it or touch a .git folder. */
export function safePath(path: string, root = "repository"): string {
  const clean = normalize(path).replace(/[\\/]+$/, "");
  const parts = clean.split(/[\\/]/);
  if (!clean || clean === "." || isAbsolute(path) || parts.includes("..")) {
    throw new Error(`paths must stay inside the ${root}, got "${path}"`);
  }
  // In any case: .GIT is .git on macOS and Windows.
  if (parts.some((part) => part.toLowerCase() === ".git")) {
    throw new Error(`paths can't be in .git, got "${path}"`);
  }
  return clean;
}
