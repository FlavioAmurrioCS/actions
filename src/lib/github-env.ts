import { readFileSync } from "node:fs";

interface EventPayload {
  pull_request?: { number?: number; head?: { sha?: string; repo?: { full_name?: string } } };
}

/** The triggering event's payload; empty outside Actions. Avoids loading @actions/github. */
export function eventPayload(): EventPayload {
  const path = process.env.GITHUB_EVENT_PATH;
  if (!path) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8")) as EventPayload;
  } catch {
    return {};
  }
}

/** The commit the results describe: a PR's head, otherwise the pushed commit. */
export function headSha(): string | undefined {
  return eventPayload().pull_request?.head?.sha || process.env.GITHUB_SHA || undefined;
}

export function runUrl(): string | undefined {
  const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: id } = process.env;
  return server && repo && id ? `${server}/${repo}/actions/runs/${id}` : undefined;
}

/** Fenced code block whose fence is longer than any backtick run in `text`. */
export function codeBlock(text: string, lang = ""): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${lang}\n${text}\n${fence}`;
}
