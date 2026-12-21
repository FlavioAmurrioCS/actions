# `actions`

Small, reusable GitHub Actions ("Lego pieces") written in TypeScript.

```yaml
- uses: FlavioAmurrioCS/actions/<name>@v1
```

## Actions

| Action                              | Description                                             |
| ----------------------------------- | ------------------------------------------------------- |
| [`pre-commit`](pre-commit/)         | Run pre-commit and write a report fragment.             |
| [`sticky-comment`](sticky-comment/) | Collect fragments into one PR comment, edited in place. |

Producer actions such as `pre-commit` write **fragments**: small JSON files
that each describe one result (see the format below).
`sticky-comment` reads every fragment and renders them as sections of one PR
comment and of the job summary.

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
| `cache`        | `true`                               | Cache the hook environments    |
| `id`           | `pre-commit`                         | Fragment id, the section key   |
| `title`        | the id                               | Section title                  |
| `order`        | none                                 | Section position, see below    |
| `fragment-dir` | `$RUNNER_TEMP/pr-report`             | Where to write the fragment    |

Outputs: `result` (`success` or `failure`) and `fragment` (its path).

- **Runner:** `auto` uses pre-commit when it's on PATH, otherwise prek.
- **Cache:** saves the runner's cache folder. For pre-commit that's
  `PRE_COMMIT_HOME` or `~/.cache/pre-commit`. For prek it's
  `prek cache dir`. The key covers the root `.pre-commit-config.yaml`, the
  runner version and the OS, as in the upstream `pre-commit/action`. Cache
  errors only log a warning.
- **Order:** sections that set `order` come first, lowest first. Sections
  without one follow, sorted by id.

### `sticky-comment`

| Input          | Default                  | Description                           |
| -------------- | ------------------------ | ------------------------------------- |
| `fragment-dir` | `$RUNNER_TEMP/pr-report` | Reads `*.json` fragments, recursively |
| `key`          | `pr-report`              | Separate keys make separate comments  |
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
- **Concurrent runs:** two workflows updating the comment at once can overwrite
  each other. Give the workflows a `concurrency` group.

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
  "details": "markdown, shown collapsed",
  "runUrl": "https://github.com/…/actions/runs/…",
  "order": 1
}
```

`status` is one of `success`, `failure`, `skipped` or `neutral`. Only
`version`, `id`, `title` and `status` are required. See `src/lib/fragment.ts`.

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

Tools are pinned in `.config/mise/config.toml`. That includes Node 24, pnpm,
Vite+, changie and the lint tools.

```sh
mise run setup  # sync vale styles, install the pre-commit hooks
vp install
vp check        # format, lint, type check
vp test
vp pack         # build dist/ (commit the result; CI fails when it is stale)
mise run lint   # every pre-commit hook on every file
```

## Changelog and releases

`CHANGELOG.md` is generated by [`changie`](https://changie.dev). Don't edit
it by hand. All actions share one version.

- **Add an entry** for every user-facing change with `changie new`. It writes
  a fragment to `.changes/unreleased/`. Changes that only touch CI or docs
  don't need one.

- **Kinds decide the version bump.** Removed is a major bump. Added, Changed
  and Deprecated are minor. Fixed and Security are patch.

- **Release** with `mise run release [version]`. The version is `auto` (the
  default), `major`, `minor`, `patch` or an explicit `vX.Y.Z`. It rolls the
  fragments into `.changes/<version>.md` and `CHANGELOG.md`, and refuses a
  version whose tag already exists. The first release names `v1.0.0`
  explicitly, since `auto` would start at `v0.1.0`.

- **Tag** the release commit, then move the major tag so `@v1` follows it:

  ```sh
  git tag v1.2.3 && git push origin v1.2.3
  git tag -f v1 && git push -f origin v1
  ```
