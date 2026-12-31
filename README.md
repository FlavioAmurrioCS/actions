# `actions`

[![Tests](https://github.com/FlavioAmurrioCS/actions/actions/workflows/main.yaml/badge.svg?branch=main)](https://github.com/FlavioAmurrioCS/actions/actions/workflows/main.yaml?query=branch%3Amain)
[![GitHub Release](https://img.shields.io/github/v/release/FlavioAmurrioCS/actions)](https://github.com/FlavioAmurrioCS/actions/releases)
[![npm version](https://img.shields.io/npm/v/@flavioamurriocs/actions.svg)](https://www.npmjs.com/package/@flavioamurriocs/actions)

Small, reusable GitHub Actions ("Lego pieces") written in TypeScript.

```yaml
- uses: FlavioAmurrioCS/actions/<name>@v1
```

## Actions

| Action                                    | Description                                                    |
| ----------------------------------------- | -------------------------------------------------------------- |
| [`pre-commit`](pre-commit/)               | Run pre-commit or prek and write a report fragment.            |
| [`junit-report`](junit-report/)           | Turn JUnit XML test reports into a report fragment.            |
| [`coverage-report`](coverage-report/)     | Turn coverage reports into a report fragment.                  |
| [`sticky-comment`](sticky-comment/)       | Collect report fragments into one PR comment.                  |
| [`changie`](changie/)                     | Roll changie fragments into a release, or read the latest.     |
| [`sticky-pr`](sticky-pr/)                 | Commit changes to one branch and open or update its PR.        |
| [`sync-files`](sync-files/)               | Copy files from another repository or folder.                  |
| [`push-to-pr`](push-to-pr/)               | Push regenerated files to a PR's branch, such as Renovate's.   |
| [`release`](release/)                     | Tag a release, move the major tag, create the Release.         |
| [`release-comments`](release-comments/)   | Comment on the issues a release closes.                        |
| [`python-dist-check`](python-dist-check/) | Check that each built Python distribution reports its version. |

The actions pass **fragments** to each other: small JSON files that each
describe one result (see the format below). Reports and changes go in separate
folders so they don't mix:

- **Reports**, such as lint results, go to `$RUNNER_TEMP/pr-report`.
  `sticky-comment` renders them as sections of one PR comment and of the job
  summary.
- **Changes**, such as a release roll-up, go to `$RUNNER_TEMP/pr-changes`.
  `sticky-pr` renders them as the description of the PR it opens for those
  changes.

```yaml
permissions:
  contents: read
  pull-requests: write

steps:
  - uses: actions/checkout@v7
  # pre-commit or prek, and the hooks' tools, must be on PATH, for example via mise.
  - uses: jdx/mise-action@v5
  - uses: FlavioAmurrioCS/actions/pre-commit@v1
  - if: ${{ always() }}
    uses: FlavioAmurrioCS/actions/sticky-comment@v1
```

### `pre-commit`

Runs `pre-commit run <args> --verbose --color=never`, or the same with
[prek](https://github.com/j178/prek). It writes the fragment, then fails the
step if the run failed. Run `sticky-comment` with `if: always()` so the report
still gets posted.

| Input          | Default                              | Description                    |
| -------------- | ------------------------------------ | ------------------------------ |
| `runner`       | `auto`                               | `pre-commit`, `prek` or `auto` |
| `args`         | `--all-files --show-diff-on-failure` | Arguments for `<runner> run`   |
| `skip`         | none                                 | Hook ids to skip, see below    |
| `cache`        | `true`                               | Cache the hook environments    |
| `id`           | `pre-commit`                         | Fragment id, the section key   |
| `title`        | the id                               | Section title                  |
| `order`        | none                                 | Section position, see below    |
| `fragment-dir` | `$RUNNER_TEMP/pr-report`             | Where to write the fragment    |

Outputs: `result` (`success` or `failure`) and `fragment` (its path).

- **Runner:** `auto` uses pre-commit when it's on PATH, otherwise prek.

- **Skip:** hook ids to skip, one per line, comma-separated, or as a JSON
  array. They're added to any `SKIP` already set in the environment, and the
  summary names them. An id that matches no hook gets a warning annotation.

  ```yaml
  - uses: FlavioAmurrioCS/actions/pre-commit@v1
    with:
      skip: |
        vale
        # zizmor runs in its own workflow
        zizmor
  ```

- **Cache:** saves the runner's cache folder. For pre-commit that's
  `PRE_COMMIT_HOME` or `~/.cache/pre-commit`. For prek it's
  `prek cache dir`. The key covers the root `.pre-commit-config.yaml`, the
  runner version and the OS, as in the upstream `pre-commit/action`. Cache
  errors only log a warning.

- **Order:** sections that set `order` come first, lowest first. Sections
  without one follow, sorted by id.

### `junit-report`

Reads JUnit XML test reports and writes a fragment with the counts, the
failed tests and their output. It only reads reports: run the tests first,
then this action with `if: ${{ !cancelled() }}` so failures get reported too.

| Input             | Default                  | Description                       |
| ----------------- | ------------------------ | --------------------------------- |
| `files`           | required                 | Report globs, one per line        |
| `if-no-files`     | `warn`                   | `warn`, `error` or `ignore`       |
| `max-failures`    | `20`                     | Failed tests listed, with details |
| `label`           | none                     | Label per report, for a matrix    |
| `annotate`        | `true`                   | Annotate failed tests             |
| `fail-on-failure` | `false`                  | Fail this step when a test failed |
| `id`              | `tests`                  | Fragment id, the section key      |
| `title`           | the id                   | Section title                     |
| `order`           | none                     | Section position                  |
| `fragment-dir`    | `$RUNNER_TEMP/pr-report` | Where to write the fragment       |

Outputs: `result`, `failed` (the number of failed tests) and `fragment`.

Most test runners can write JUnit XML:

| Runner | Report                                                            |
| ------ | ----------------------------------------------------------------- |
| pytest | `pytest --junitxml=junit.xml`                                     |
| Vitest | `vitest --reporter=default --reporter=junit --outputFile.junit=…` |
| Jest   | the `jest-junit` reporter                                         |
| Go     | `gotestsum --junitfile junit.xml`                                 |
| Maven  | Surefire's `target/surefire-reports/*.xml`                        |

```yaml
- run: pytest --junitxml=junit.xml
- if: ${{ !cancelled() }}
  uses: FlavioAmurrioCS/actions/junit-report@v1
  with:
    files: junit.xml
    title: Tests
- if: ${{ !cancelled() }}
  uses: FlavioAmurrioCS/actions/sticky-comment@v1
```

- **Names:** when the report or the failure gives a pytest test's file, the
  test shows as its node id, such as
  `tests/test_api.py::TestUser::test_name`. Paste one into `pytest` to rerun
  the test. Other runners show the class name and the test name.

- **Counts** come from the test cases, not the suites' totals. `<error>`
  counts as a failure. A test that passed on a rerun (Surefire's
  `flakyFailure`) passes, and the summary counts it as flaky.

- **Annotations:** a failed test gets an error annotation when the report
  says where it failed. The location comes from the failure text, such as
  pytest's `tests/test_api.py:8:` or Vitest's `❯ tests/math.test.ts:9:20`,
  then from the `file` and `line` attributes. Set `annotate: false` when the
  test runner already annotates failures. Vitest does in GitHub Actions
  unless the run picks its reporters, and pytest does with a plugin such as
  `pytest-github-actions-annotate-failures`.

- **Annotation limit:** GitHub keeps 10 errors per step. Past that, the tenth
  error also counts the failures left out, and the section lists them, up to
  `max-failures`.

- **Missing reports:** with `warn`, the section says no report was found. A
  test step that crashed before writing one still shows up that way. A report
  that isn't valid JUnit XML fails the step.

- **Matrix jobs:** upload each job's report, then run `junit-report` once on
  all of them with a `label`. download-artifact puts each artifact in a
  folder of its own name, so `{dir}` labels each report by its job. The start
  all labels share, such as `junit-`, is dropped. Give the report job
  `if: ${{ !cancelled() }}`. Without it, a job with `needs:` is skipped when a
  test job fails, which is when the section matters most.

  ```yaml
  jobs:
    test:
      runs-on: ubuntu-latest
      strategy:
        matrix:
          python: ["3.12", "3.13"]
      steps:
        # ... run the tests, writing junit.xml
        - if: ${{ !cancelled() }}
          uses: actions/upload-artifact@v7
          with:
            name: junit-${{ matrix.python }}
            path: junit.xml
    report:
      runs-on: ubuntu-latest
      needs: test
      if: ${{ !cancelled() }}
      permissions:
        pull-requests: write # for sticky-comment
      steps:
        - uses: actions/download-artifact@v8
          with:
            pattern: junit-*
            path: junit
        - uses: FlavioAmurrioCS/actions/junit-report@v1
          with:
            files: junit/*/junit.xml
            label: "{dir}"
        - uses: FlavioAmurrioCS/actions/sticky-comment@v1
  ```

  The section counts every job, and its details have a table per job. Each
  failed test gets one item and one annotation that list its jobs, such as
  `tests/test_api.py::test_x [3.12, 3.13]`. When the jobs fail with
  different messages, the details show each message with its jobs.

  A job that doesn't upload a report, such as one that crashed before the
  tests ran, is missing from the section and its table. The job itself still
  fails, and its check shows red.

### `coverage-report`

Reads Cobertura XML or LCOV coverage reports and writes a fragment with the
total and the coverage of the lines the PR changes. A total such as 84% says
little in a review. "3 of 5 changed lines are covered, line 40 in `cart.py`
isn't" is something to act on.

| Input               | Default                  | Description                               |
| ------------------- | ------------------------ | ----------------------------------------- |
| `files`             | required                 | Report globs, one per line                |
| `min-coverage`      | none                     | Minimum line coverage of the report, %    |
| `min-diff-coverage` | none                     | Minimum line coverage of changed lines, % |
| `fail-on-threshold` | `false`                  | Fail this step below a minimum            |
| `annotate`          | `false`                  | Warn on uncovered changed lines           |
| `base`              | the PR's base branch     | Ref to compare with                       |
| `if-no-files`       | `warn`                   | `warn`, `error` or `ignore`               |
| `id`                | `coverage`               | Fragment id, the section key              |
| `title`             | the id                   | Section title                             |
| `order`             | none                     | Section position                          |
| `fragment-dir`      | `$RUNNER_TEMP/pr-report` | Where to write the fragment               |

Outputs: `result`, `coverage`, `diff-coverage` and `fragment`.

| Format        | Written by                                                           |
| ------------- | -------------------------------------------------------------------- |
| Cobertura XML | pytest-cov (`--cov-report=xml`), coverage.py, Vitest, Jest, coverlet |
| LCOV          | Vitest, Jest, c8, coverage.py (`coverage lcov`), `cargo llvm-cov`    |

```yaml
- uses: actions/checkout@v7
  with:
    fetch-depth: 0 # for the changed lines
- run: pytest --cov --cov-report=xml
- if: ${{ !cancelled() }}
  uses: FlavioAmurrioCS/actions/coverage-report@v1
  with:
    files: coverage.xml
    min-diff-coverage: 80
```

- **Changed lines** come from `git diff` against the merge-base with the PR's
  base branch, uncommitted changes included. Lines the report has no data
  for, such as comments, don't count. On the base branch itself, such as on a
  push to `main`, the section shows the total only.
- **Measure the source only**, such as `--cov=src`. When the report includes
  the tests, changed test lines count as covered changed lines.
- **Status:** `failure` below a minimum, and `neutral` when the PR doesn't
  change any line with coverage data. Otherwise `success`. The step fails only with
  `fail-on-threshold`.
- **Annotations:** GitHub keeps 10 warnings per step. Past that, the last
  warning says how many runs it left out, and the section lists them all.
- **Matrix jobs:** upload each job's report and run `coverage-report` once on
  all of them, with `annotate` there. With a step per job, every job
  annotates the same lines.
- **Several reports merge.** Hits add up. Within one format, a branch counts
  as covered when any report took it. That needs LCOV, or Cobertura from
  coverage.py, whose reports list the missed branches. Other Cobertura
  reports give counts only. For those, and across formats, the action keeps
  the higher count, a lower bound. For a matrix, write the same format in
  every job.
- **Numbers:** the section shows lines and branches apart and rounds down.
  pytest-cov's terminal report with `branch = true` combines the two into one
  number, so it differs.
- **Paths:** the action joins Cobertura's file names with its `<source>`
  roots and uses the first path that exists. Every report path becomes a path
  from the repository root.
- **Vitest:** prefer LCOV (`lcovonly`). Vitest's Cobertura leaves out
  branches on lines without a statement, such as default parameters.

### `sticky-comment`

| Input          | Default                  | Description                           |
| -------------- | ------------------------ | ------------------------------------- |
| `fragment-dir` | `$RUNNER_TEMP/pr-report` | Reads `*.json` fragments, recursively |
| `key`          | `pr-report`              | Separate keys make separate comments  |
| `state`        | `complete`               | `complete`, `pending` or `cancelled`  |
| `github-token` | `github.token`           | Needs `pull-requests: write`          |

Outputs: `comment-id` and `comment-url`.

- **One comment per key.** The first run creates it; later runs edit it in
  place, so re-runs don't notify subscribers. Duplicates get deleted.
- **Section-level updates.** Each fragment replaces only the section with the
  same id. Sections from other jobs or workflows stay as they are.
- **Outdated sections.** A kept section whose commit isn't the PR head gets an
  "Outdated" warning.
- **Size limit.** When the comment would pass GitHub's 65,536-character limit,
  details get truncated first.
- **Not a PR, or a PR from a fork:** writes the job summary only. Fork PRs get
  a read-only token.
- **Concurrent runs:** the comment records the run ID and attempt that last
  wrote to it, per workflow. An older run of the same workflow leaves a newer
  one's notice or results alone, and writes the job summary only. Jobs that
  update the comment at the same moment can still overwrite each other. Give
  the workflows a `concurrency` group.

#### Show that a run is in progress

The report comes last, so until then a new PR has no comment, and after a push
the old results look current. With `state: pending`, a first job posts a notice
in the same comment:

> ⏳ **Checks are running** for `abc1234` · View run\
> The results below are from `def5678` and will be replaced.

```yaml
jobs:
  pending:
    if: ${{ github.event_name == 'pull_request' }}
    continue-on-error: true
    runs-on: ubuntu-latest
    permissions:
      pull-requests: write
    steps:
      - uses: FlavioAmurrioCS/actions/sticky-comment@v1
        with:
          state: pending

  test:
  # ... run the tests and upload their fragments

  report:
    needs: [pending, test]
    if: ${{ !cancelled() }}
    runs-on: ubuntu-latest
    permissions:
      pull-requests: write
    steps:
      # ... download the fragments
      - uses: FlavioAmurrioCS/actions/sticky-comment@v1
      - name: Every job passed
        env:
          NEEDS: ${{ toJSON(needs) }}
        run: jq -e 'del(.pending) | all(.[]; .result == "success")' <<< "$NEEDS"

  cancelled:
    needs: report
    if: >-
      ${{ github.event_name == 'pull_request'
      && (cancelled() || needs.report.result == 'cancelled') }}
    runs-on: ubuntu-latest
    permissions:
      pull-requests: write
    steps:
      - uses: FlavioAmurrioCS/actions/sticky-comment@v1
        with:
          state: cancelled
```

- **`pending`** creates the comment, or puts the notice above the old results.
  Keep it in its own job that doesn't check out the PR, so the PR's code never
  runs with `pull-requests: write`.
- **`complete`**, the default, replaces the notice with the results. Without
  fragments, it says that there's nothing to report. `report` needs `pending`,
  so the notice can't arrive after the results.
- **`cancelled`** changes the notice only while it belongs to the same run and
  attempt. It needs a separate job, because `report` doesn't start in a
  cancelled run.
- **Failures:** when the notice can't be posted, `pending` and `cancelled` only
  log a warning. `del(.pending)` covers the job itself failing or being
  skipped.
- **Notifications:** GitHub notifies people when a comment is created, so on a
  new PR they get the placeholder instead of the results.

### `changie`

Expects `changie` on PATH, such as from `jdx/mise-action`.

| Input             | Default                   | Description                                        |
| ----------------- | ------------------------- | -------------------------------------------------- |
| `command`         | `batch`                   | `batch` or `latest`                                |
| `version`         | `auto`                    | batch: `auto`, `major`, `minor`, `patch`, `vX.Y.Z` |
| `initial-version` | none                      | batch: first release for a bump keyword            |
| `fragment-dir`    | `$RUNNER_TEMP/pr-changes` | batch: where to write the fragment                 |

- **`batch`** runs `changie batch` and `changie merge`. It refuses a version
  whose tag exists, so check out with `fetch-depth: 0`. Without pending
  fragments it sets `changed` to `false` and does nothing. Otherwise it writes
  a change fragment with the release notes.
- **`latest`** outputs the latest released version, or an empty string before
  the first release.

Outputs: `changed`, `version` and `notes-file` (`.changes/<version>.md`).

### `sticky-pr`

| Input            | Default                   | Description                          |
| ---------------- | ------------------------- | ------------------------------------ |
| `branch`         | required                  | Branch to force-push                 |
| `base`           | default branch            | Base branch of the PR                |
| `title`          | the only fragment's title | PR title                             |
| `commit-message` | the title                 | Commit message                       |
| `add-paths`      | everything                | Paths to commit                      |
| `fragment-dir`   | `$RUNNER_TEMP/pr-changes` | Change fragments for the description |
| `token`          | `github.token`            | See below                            |

Outputs: `changed`, `pr-number` and `pr-url`.

- **Updates in place:** each run commits on top of the checkout and
  force-pushes `branch`, then updates the open PR or opens one.
- **Combines changes:** steps before it each change files and write a change
  fragment. The PR description gets a section per fragment.
- **Token:** the token is passed as a header, never written to `.git/config`.
  With `github.token`, turn on "Allow GitHub Actions to create and approve
  pull requests" in Settings, Actions, General. CI on a PR from
  `github.token` doesn't always start on its own: GitHub may hold the run
  until someone approves it on the run page. Pass a
  [GitHub App token](#use-your-own-github-app) or PAT to have CI run as on
  any other PR.

### `sync-files`

Copies chosen files from another repository or folder into the checkout, and
writes a change fragment, so `sticky-pr` can open a PR when they change.

| Input          | Default                   | Description                                |
| -------------- | ------------------------- | ------------------------------------------ |
| `repository`   | none                      | Repository to copy from, as `owner/name`   |
| `ref`          | its default branch        | Branch, tag or full commit SHA             |
| `token`        | `github.token`            | Needs read access to `repository`          |
| `from`         | none                      | Folder to copy from                        |
| `source`       | a link to the commit      | Names the source in the PR description     |
| `files`        | required                  | One `source => destination` or path a line |
| `fragment-dir` | `$RUNNER_TEMP/pr-changes` | Where to write the change fragment         |

Outputs: `changed`, `files` (the destinations that changed, one per line) and
`sha` (the source commit, empty with `from`).

Set either `repository` or `from`. This workflow copies two configs from
another repository, and keeps one PR up to date with them:

```yaml
- uses: actions/checkout@v7
- id: sync
  uses: FlavioAmurrioCS/actions/sync-files@v1
  with:
    repository: FlavioAmurrioCS/.dotfiles
    files: |
      .config/vale.ini
      .config/ryl/ryl.toml => .config/ryl.toml
- if: ${{ steps.sync.outputs.changed == 'true' }}
  uses: FlavioAmurrioCS/actions/sticky-pr@v1
  with:
    branch: chore/sync-dotfiles
```

- **Checks first:** it checks every line before it copies any file. If a file
  is missing, the step fails before it copies the others, and the error lists
  every problem.
- **Paths:** both sides are files, not folders or patterns. It refuses
  symlinks, paths that leave the source or the checkout, and anything in
  `.git`.
- **Source code never runs.** With `repository`, it fetches one commit into a
  temporary folder, with git hooks off, and deletes the folder afterwards.
- **Executable bit:** copied with the file. `curl -o` and
  `download-artifact` don't set it, so run `chmod +x` on a script in `from`.
- **Git LFS:** a file in LFS is copied as its pointer.
- **Private repositories:** `github.token` reads only the workflow's own.
  For another one, pass a GitHub App token or PAT.
- **Commit only these files:** pass the `files` output to `add-paths` of
  `sticky-pr`. Add any other file the job writes, such as a changelog entry.
- **Workflow files:** a copy into `.github/workflows/` works, but GitHub
  rejects the push from `sticky-pr` unless its token can write workflows.
  `github.token` can't. A GitHub App needs the Workflows permission.
- **Reverted changes:** when the source changes back to match the checkout,
  `changed` is `false`, and `sticky-pr` doesn't close a PR it opened before.
  Close it by hand.

#### Copy from other sources

With `from`, an earlier step gets the files. Put them in `runner.temp`, since
`sticky-pr` commits everything new in the checkout. Use `source` to say where
they came from.

One file, such as a schema:

```yaml
- env:
    SRC: ${{ runner.temp }}/src
  run: |
    mkdir -p "$SRC"
    curl -fsSL -o "$SRC/schema.json" https://example.com/schema.json
- uses: FlavioAmurrioCS/actions/sync-files@v1
  with:
    from: ${{ runner.temp }}/src
    source: https://example.com/schema.json
    files: schema.json => schemas/example.json
```

An archive, with the same `sync-files` step:

```yaml
- env:
    SRC: ${{ runner.temp }}/src
  shell: bash # stops when curl fails
  run: |
    mkdir -p "$SRC"
    curl -fsSL https://example.com/configs.tar.gz | tar -xz -C "$SRC"
```

A Docker image, where `source` can be its tag. `-L` copies the file that a
symlink points to:

```yaml
- env:
    SRC: ${{ runner.temp }}/src
  run: |
    mkdir -p "$SRC"
    id=$(docker create ghcr.io/example/image:1.2.3)
    docker cp -L "$id:/etc/app/config.toml" "$SRC/config.toml"
    docker rm "$id"
```

### `push-to-pr`

| Input          | Default           | Description                          |
| -------------- | ----------------- | ------------------------------------ |
| `paths`        | required          | Paths to commit                      |
| `from`         | none              | Folder mirroring the repository root |
| `message`      | required          | Commit message                       |
| `branch`       | the PR's branch   | Branch to push to                    |
| `expected-sha` | the PR's head SHA | Commit the files were built from     |
| `token`        | `github.token`    | Needs `contents: write`              |

Outputs: `changed` and `sha`.

It's the second half of finishing a Renovate PR in two jobs. The first job
regenerates files with a read-only token and uploads them as an artifact.
The second downloads the artifact into a checkout of the PR's branch, then
runs this action, which:

1. Stops if the branch isn't at `expected-sha` any more. The run for the
   newer commit takes over.
2. Replaces each of `paths` with its copy under `from`. A folder is replaced
   as a whole, and a path missing from `from` is deleted.
3. Commits as `github-actions[bot]` with git hooks turned off, then pushes
   with the token in a header. The checkout can use
   `persist-credentials: false`.

Add `41898282+github-actions[bot]@users.noreply.github.com` to
`gitIgnoredAuthors` in `renovate.json`, or Renovate stops rebasing the
branch after the commit. With `github.token`, the runs that the push starts
wait for **Approve workflows to run** on the PR. A
[GitHub App token](#use-your-own-github-app) avoids that.

`from` mirrors the repository root: `dist` is read from `<from>/dist`.
`upload-artifact` stores paths relative to their deepest common folder, so
when it uploads only `.config/mise/`, download it to
`<from>/.config/mise`.

```yaml
push:
  needs: lock
  if: ${{ needs.lock.outputs.changed == 'true' }}
  runs-on: ubuntu-latest
  permissions:
    contents: write
  steps:
    - uses: actions/checkout@v7
      with:
        ref: ${{ github.head_ref }}
        persist-credentials: false
    - uses: actions/download-artifact@v8
      with:
        name: mise-lock
        path: ${{ runner.temp }}/locked/.config/mise
    - uses: FlavioAmurrioCS/actions/push-to-pr@v1
      with:
        from: ${{ runner.temp }}/locked
        paths: |
          .config/mise/mise.lock
          .config/mise/locks
        message: Update mise.lock
```

### `release`

| Input        | Default            | Description                                          |
| ------------ | ------------------ | ---------------------------------------------------- |
| `version`    | required           | `vX.Y.Z`                                             |
| `sha`        | the workflow's SHA | Commit to tag                                        |
| `notes-file` | none               | Notes, without the `##` heading; none generates them |
| `move-major` | `false`            | Point `vX` at the release                            |
| `move-minor` | `false`            | Point `vX.Y` at the release                          |
| `token`      | `github.token`     | Needs `contents: write`                              |

Outputs: `released` and `release-url`. When the version's tag already exists,
it does nothing and sets `released` to `false`, so it never moves `vX` back.

In a GitHub Actions repository, where users pin `@v1`, turn on `move-major`
so `v1` follows every release:

```yaml
- uses: FlavioAmurrioCS/actions/release@v1
  with:
    version: ${{ steps.latest.outputs.version }}
    notes-file: ${{ steps.latest.outputs.notes-file }}
    move-major: true
```

### `release-comments`

| Input                     | Default                   | Description                                     |
| ------------------------- | ------------------------- | ----------------------------------------------- |
| `version`                 | required                  | The released tag, `vX.Y.Z`                      |
| `previous-version`        | highest `vX.Y.Z` below it | The release to compare with                     |
| `require-changelog-entry` | `true`                    | Only PRs that add a changie fragment count      |
| `footer`                  | none                      | Text after the comment's sentence               |
| `key`                     | `release-comments`        | Names the hidden marker                         |
| `dry-run`                 | `false`                   | Log the comments instead of posting them        |
| `token`                   | `github.token`            | Needs `issues: write` and `pull-requests: read` |

Output: `issues`, the comma-separated numbers of the issues it commented on.

It lists the PRs merged between `previous-version` and `version`. For each
one that adds a changie fragment, it asks GitHub which issues the PR closes:
closing keywords in its description, or issues linked in the sidebar. Each of
those that's closed and in the same repository gets one comment, such as
`Released in [v1.5.0](<release URL>) by #32.` A hidden marker keeps a
rerun from posting it twice. With `require-changelog-entry: false`, PRs
without an entry count too, so CI and docs changes also get comments.

Run it in a second job after `release`. A workflow on `release: published`
won't start when the release is created with `github.token`.

```yaml
comment:
  needs: release # its outputs: released, version
  if: ${{ needs.release.outputs.released == 'true' }}
  runs-on: ubuntu-latest
  permissions:
    contents: read
    issues: write
    pull-requests: read
  steps:
    - uses: actions/checkout@v7
    - uses: FlavioAmurrioCS/actions/release-comments@v1
      with:
        version: ${{ needs.release.outputs.version }}
```

The idea comes from `comment-release-fixes`, which mise uses, in
[jdx/workflows](https://github.com/jdx/workflows).

### `python-dist-check`

| Input      | Default                              | Description                                      |
| ---------- | ------------------------------------ | ------------------------------------------------ |
| `version`  | `uv version --short`                 | The version each distribution should report      |
| `command`  | none                                 | Console script to run with `--version`           |
| `package`  | the project's name from `uv version` | Distribution name for the metadata check         |
| `dist-dir` | `dist`                               | Folder with the built `.whl` and `.tar.gz` files |

A smoke test after `uv build`. It installs each wheel and source archive in
`dist-dir` in a clean environment, and checks the version it reports:

- With `command`, it runs `uvx --isolated --from <dist> <command> --version`
  and takes the last word printed.
- Without, it reads `importlib.metadata.version(<package>)` through
  `uv run --isolated --no-project --with <dist>`.

Before comparing, it drops a leading `v` and the leading zeros in each
number, as Python's version normalization does. A tag such as `v2026.01.05`
then matches `2026.1.5`. It reports every distribution that fails, then fails
the step, and lists each one with its version in the job summary. It needs
`uv` on `PATH`. When `version` or `package` is empty, it reads them with
`uv version` in the working directory.

```yaml
- run: uv build
- uses: FlavioAmurrioCS/actions/python-dist-check@v1
  with:
    command: yurt
    version: ${{ needs.release.outputs.version }}
```

#### Fragments from other jobs

Fragments live in one job's `$RUNNER_TEMP`. To combine jobs, upload each
job's fragments as an artifact. Then download them all in the job that runs
`sticky-comment`:

```yaml
# In each producer job, after the action:
- if: ${{ always() }}
  uses: actions/upload-artifact@v7
  with:
    name: pr-report-${{ github.job }}
    path: ${{ runner.temp }}/pr-report
# In the reporting job:
- uses: actions/download-artifact@v8
  with:
    pattern: pr-report-*
    path: ${{ runner.temp }}/pr-report
- uses: FlavioAmurrioCS/actions/sticky-comment@v1
```

#### Fragment format

```json
{
  "version": 1,
  "id": "pre-commit",
  "title": "pre-commit",
  "status": "failure",
  "sha": "5b0f027…",
  "summary": "11 passed · 1 failed · 0 skipped",
  "items": [{ "name": "vale", "status": "failure", "note": "exit code 1" }],
  "itemsSummary": "1 failed hook",
  "details": "markdown, shown collapsed",
  "detailsOpen": false,
  "runUrl": "https://github.com/…/actions/runs/…",
  "order": 1
}
```

`status` is one of `success`, `failure`, `skipped` or `neutral`. Only
`version`, `id`, `title` and `status` are required. `itemsSummary` labels
the items, "N checks" by default. `detailsOpen` shows the details expanded,
which the `changie` action uses for release notes. See
`src/lib/fragment.ts`.

## Use your own GitHub App

GitHub holds CI on a PR that `github.token` opens or updates until someone
clicks **Approve workflows to run**. With a token from a GitHub App, CI starts
by itself. The actions take the token and never need the App's key.

1. [Register an App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app)
   with webhooks off, and give it the repository permissions in the table.
   Install it on your repository.

   | Action       | Permissions (read and write) |
   | ------------ | ---------------------------- |
   | `sticky-pr`  | Contents and Pull requests   |
   | `push-to-pr` | Contents                     |

2. Create an environment that only `main` can use. A PR runs its own version
   of the workflows, and a changed one could read a repository secret.

   ```sh
   repo=OWNER/REPO
   env="repos/$repo/environments/release-pr"
   gh api -X PUT "$env" \
     -F 'deployment_branch_policy[protected_branches]=false' \
     -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api -X POST "$env/deployment-branch-policies" \
     -f name=main -f type=branch
   ```

3. Add the App's client ID and private key to the environment:

   ```sh
   gh variable set APP_CLIENT_ID -R "$repo" --env release-pr --body "<client id>"
   gh secret set APP_PRIVATE_KEY -R "$repo" --env release-pr < private-key.pem
   ```

4. Create the token in the workflow. Without `APP_CLIENT_ID`, this falls back
   to `github.token`:

   ```yaml
   jobs:
     prepare-release:
       runs-on: ubuntu-latest
       environment:
         name: release-pr
         deployment: false
       permissions: # for the fallback
         contents: write
         pull-requests: write
       steps:
         # Check out the repository and change files here.
         - id: app
           if: ${{ vars.APP_CLIENT_ID != '' }}
           uses: actions/create-github-app-token@v3
           with:
             client-id: ${{ vars.APP_CLIENT_ID }}
             private-key: ${{ secrets.APP_PRIVATE_KEY }}
             permission-contents: write
             permission-pull-requests: write
         - uses: FlavioAmurrioCS/actions/sticky-pr@v1
           with:
             branch: chore/release
             token: ${{ steps.app.outputs.token || github.token }}
   ```

This environment doesn't work for `push-to-pr` in a `pull_request` workflow,
because those runs aren't on `main`. Letting them in gives every PR branch in
the repository access to the key. This repository uses its App only for the
release PR.

## Use from npm

Some organizations don't allow workflows to use external actions. The same
actions are on npm as `@flavioamurriocs/actions`, with the same versions, so
your own actions repository can depend on them.

A runner doesn't install `node_modules` for an action, so bundle the package
into your repository's own `dist/`. You write the `action.yml` of each action
you want to offer. Workflows then use `<org>/actions/junit-report@<ref>`.

Add `@flavioamurriocs/actions` to `devDependencies`. `src/index.ts` is one
line:

```ts
export { run } from "@flavioamurriocs/actions/run";
```

Build it into `dist/` with every dependency included, as `vite.config.ts`
does here, and commit `dist/`. Each action you want is a folder with an
`action.yml` and this `main.js`:

```js
import { run } from "../dist/index.js";

await run("junit-report");
```

- **Start from the package's `action.yml`**, in
  `node_modules/@flavioamurriocs/actions/<name>/`. Keep every input with a
  default there, such as `token` or a `true` or `false` input. The code
  relies on those defaults.
- **Compare it again on each update.** A new input does nothing until your
  `action.yml` lists it, and a major version can remove one.
- `actionNames` lists the names that `run` accepts.
- **Runners** must support `node24` actions.

### Create fragments from your own code

The package is also a small typed library for [fragments](#fragment-format).
Use it in your own actions or scripts to add a section to the PR comment:

```ts
import { fragmentDir, headSha, runUrl, writeFragment } from "@flavioamurriocs/actions";

await writeFragment(fragmentDir(), {
  version: 1,
  id: "licenses",
  title: "Licenses",
  status: "failure",
  sha: headSha(),
  summary: "1 package has an unapproved license",
  items: [{ name: "left-pad", status: "failure", note: "WTFPL" }],
  runUrl: runUrl(),
});
```

Run it before `sticky-comment` in the same job. To customize a section from
another action, change its fragment in a step between that action and
`sticky-comment`:

```ts
import { fragmentDir, readFragments, writeFragment } from "@flavioamurriocs/actions";

const dir = fragmentDir();
for (const fragment of await readFragments(dir)) {
  if (fragment.id !== "coverage") continue;
  await writeFragment(dir, { ...fragment, title: "Coverage (team A)", order: 1 });
}
```

| Export                               | Description                                               |
| ------------------------------------ | --------------------------------------------------------- |
| `writeFragment(dir, fragment)`       | Write a fragment and return its path                      |
| `readFragments(dir)`                 | Read every fragment in a folder                           |
| `parseFragment(text)`                | Parse and check one fragment's JSON                       |
| `fragmentDir(input?, name?)`         | `input`, or the default folder when it's empty            |
| `REPORT_DIR`, `CHANGES_DIR`          | Folder names for `sticky-comment` and `sticky-pr`         |
| `headSha()`, `runUrl()`              | The commit and the run's link, from the job's environment |
| `codeBlock(text, lang?)`             | A fenced code block that's safe for any text              |
| `renderSection(fragment)`            | The section's markdown, such as for a preview             |
| `Fragment`, `FragmentItem`, `Status` | Types                                                     |

For a `sticky-pr` description, use `fragmentDir("", CHANGES_DIR)`. The library
has no dependencies to install. An action still runs without `node_modules`,
so bundle the library into your action, as this repository does. Only these
exports and `/run` are public. The other files in `dist/` can change in any release.

## How it works

- `src/actions/<name>.ts` contains each action's code and exports `pre`, `main`
  and/or `post`. Shared code is in `src/lib/`.
- `src/index.ts` holds the registry and `run(name, phase)`. Each action is
  loaded lazily, so it gets its own chunk.
- `vp pack` bundles everything, `@actions/core` included, into one committed
  `dist/`. Actions run without `node_modules`.
- `<name>/action.yml` (`runs.using: node24`) plus one-line shims:
  `<name>/main.js` calls `run("<name>")`.

### Adding an action

1. Create `src/actions/<name>.ts` that exports `main` (and optionally `pre`/`post`).
2. Register it in `src/index.ts`.
3. Add `<name>/action.yml` and the shim files.
4. Run `vp pack` and commit `dist/`.

## Development

Tools are pinned in `.config/mise/config.toml`. That includes Node, pnpm,
Vite+, changie and the lint tools.

```sh
mise run setup  # sync vale styles, install the pre-commit hooks
vp install
vp check        # format, lint, type check
vp test         # or: mise run test
vp pack         # or: mise run build. Commit dist/; CI fails when it is stale.
mise run lint   # every pre-commit hook on every file
```

## Changelog and releases

`CHANGELOG.md` is generated by [`changie`](https://changie.dev). Don't edit
it by hand. All actions share one version.

- **Add an entry** for every user-facing change with `changie new`. It writes
  a fragment to `.changes/unreleased/`. Changes that only touch CI, tests or
  docs don't need one. The `changelog-check` hook requires one when a branch
  changes `dist/` or an `action.yml`, and its result shows in the CI comment.
  To commit without one, run `SKIP=changelog-check git commit`.

- **Kinds decide the version bump.** Removed is a major bump. Added, Changed
  and Deprecated are minor. Fixed, Security and Dependencies are patch.

- **Renovate PRs get a rebuilt `dist/`.** When an update changes `dist/`,
  `rebuild-dist.yaml` runs `vp pack` and pushes a commit with the new
  `dist/` and a Dependencies entry. GitHub holds CI for a push made with
  the workflow token. Check the new `dist/`, then click **Approve workflows
  to run** on the PR. Once the required `report` check passes, Renovate's
  auto-merge can merge it.

- **Releases are automated.** When entries reach `main`,
  `prepare-release.yaml` opens or updates a `chore(release): vX.Y.Z` PR with
  the `changie` and `sticky-pr` actions. Merging it makes `release.yaml` tag
  the merge commit, move `v1`, and create the GitHub Release with the
  changelog notes. To pick the version, run the workflow by hand:
  `gh workflow run prepare-release.yaml -f version=minor`.

- **npm gets every release.** `release.yaml` then publishes the same version
  as `@flavioamurriocs/actions`, with npm's trusted publishing instead of a
  token. The version in `package.json` isn't used. If only that job fails, use
  **Re-run failed jobs**. If the release job fails after it creates the tag, a
  re-run skips npm. Publish the tagged version with
  `gh workflow run release.yaml -f publish-npm=true`.

- **The first release is v1.0.0.** `prepare-release.yaml` passes
  `initial-version: v1.0.0`, since changie's `auto` would start at v0.1.0.

- **A GitHub App opens the release PR,** which lets CI start by itself. Its
  client ID and key are in the `release-pr` environment, as in
  [Use your own GitHub App](#use-your-own-github-app). Only `main` can use
  that environment, and running `prepare-release.yaml` from another branch
  fails. Without `APP_CLIENT_ID`, the PR uses the workflow token, and GitHub
  holds its CI until someone clicks **Approve workflows to run** on the PR.
  The PR can't merge before that, because `main` requires the `report` check
  and checks from a `workflow_dispatch` run don't count.

- **Locally,** `mise run release [version]` does the same roll-up, with
  `auto` (the default), `major`, `minor`, `patch` or `vX.Y.Z`. It refuses a
  version whose tag already exists.
