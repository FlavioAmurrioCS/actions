import * as core from "@actions/core";
import * as github from "@actions/github";
import { readFile } from "node:fs/promises";
import { stripHeading } from "../lib/changelog.ts";

type Octokit = ReturnType<typeof github.getOctokit>;

const SEMVER = /^v(\d+)\.(\d+)\.(\d+)$/;

function status(error: unknown): number | undefined {
  return (error as { status?: number }).status;
}

async function getTag(octokit: Octokit, owner: string, repo: string, tag: string) {
  try {
    const { data } = await octokit.rest.git.getRef({ owner, repo, ref: `tags/${tag}` });
    return data.object.sha;
  } catch (error) {
    if (status(error) === 404) return undefined;
    throw error;
  }
}

/** Points `tag` at `sha`, creating it or force-moving it. */
async function moveTag(octokit: Octokit, owner: string, repo: string, tag: string, sha: string) {
  if (await getTag(octokit, owner, repo, tag)) {
    await octokit.rest.git.updateRef({ owner, repo, ref: `tags/${tag}`, sha, force: true });
  } else {
    await octokit.rest.git.createRef({ owner, repo, ref: `refs/tags/${tag}`, sha });
  }
  core.info(`${tag} -> ${sha}`);
}

export async function main(): Promise<void> {
  const version = core.getInput("version", { required: true }).trim();
  const match = version.match(SEMVER);
  if (!match) throw new Error(`version must look like vX.Y.Z, got "${version}"`);
  const [, major, minor] = match;

  const octokit = github.getOctokit(core.getInput("token", { required: true }));
  const { owner, repo } = github.context.repo;
  const sha = core.getInput("sha") || github.context.sha;

  // An existing tag means this version shipped already, such as when an old
  // notes file is edited later: don't re-tag and don't move the major tag back.
  const existing = await getTag(octokit, owner, repo, version);
  if (existing) {
    core.notice(`${version} is already released (at ${existing.slice(0, 7)}); nothing to do.`);
    core.setOutput("released", "false");
    return;
  }

  await octokit.rest.git.createRef({ owner, repo, ref: `refs/tags/${version}`, sha });
  core.info(`${version} -> ${sha}`);
  if (core.getBooleanInput("move-major")) await moveTag(octokit, owner, repo, `v${major}`, sha);
  if (core.getBooleanInput("move-minor")) {
    await moveTag(octokit, owner, repo, `v${major}.${minor}`, sha);
  }

  const notesFile = core.getInput("notes-file");
  const notes = notesFile ? stripHeading(await readFile(notesFile, "utf8")) : "";
  const { data: release } = await octokit.rest.repos.createRelease({
    owner,
    repo,
    tag_name: version,
    name: version,
    body: notes || undefined,
    generate_release_notes: !notes,
  });
  core.setOutput("released", "true");
  core.setOutput("release-url", release.html_url);
  core.info(`Released ${release.html_url}`);
}
