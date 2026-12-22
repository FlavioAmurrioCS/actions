import * as glob from "@actions/glob";

export const IF_NO_FILES = ["warn", "error", "ignore"] as const;
export type IfNoFiles = (typeof IF_NO_FILES)[number];

export function parseIfNoFiles(input: string): IfNoFiles {
  const value = input || "warn";
  if (!IF_NO_FILES.includes(value as IfNoFiles)) {
    throw new Error(`Unknown if-no-files "${value}". Use warn, error or ignore.`);
  }
  return value as IfNoFiles;
}

/** Files matching the glob patterns, one per line, sorted. */
export async function findFiles(patterns: string): Promise<string[]> {
  if (!patterns.trim()) throw new Error("files is required: the reports to read.");
  const globber = await glob.create(patterns, { matchDirectories: false });
  return (await globber.glob()).sort();
}
