import * as core from "@actions/core";
import { getExecOutput } from "@actions/exec";

/** Runs git quietly and returns trimmed stdout; throws with stderr on failure. */
export async function git(args: string[]): Promise<string> {
  const result = await getExecOutput("git", args, { silent: true, ignoreReturnCode: true });
  if (result.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${result.stderr.trim() || result.stdout.trim()}`,
    );
  }
  return result.stdout.trim();
}

/** Needs the tags fetched, such as `actions/checkout` with `fetch-depth: 0`. */
export async function tagExists(tag: string): Promise<boolean> {
  const result = await getExecOutput("git", ["rev-parse", "-q", "--verify", `refs/tags/${tag}`], {
    silent: true,
    ignoreReturnCode: true,
  });
  return result.exitCode === 0;
}

/**
 * `-c` options that authenticate git over HTTPS with `token`, the way
 * actions/checkout does, so the token never lands in .git/config.
 */
export function authConfig(token: string, server = process.env.GITHUB_SERVER_URL): string[] {
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  core.setSecret(basic);
  return [
    "-c",
    `http.${server || "https://github.com"}/.extraheader=AUTHORIZATION: basic ${basic}`,
  ];
}

export const BOT_IDENTITY = [
  "-c",
  "user.name=github-actions[bot]",
  "-c",
  "user.email=41898282+github-actions[bot]@users.noreply.github.com",
];

/** `-c` options that keep hooks from the repository or the runner's git config from running. */
export const NO_HOOKS = ["-c", "core.hooksPath=/dev/null"];
