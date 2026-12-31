# actions Change Log

## v1.10.1 - 2026-12-31

### Dependencies

- Update Vite+

## v1.10.0 - 2026-12-28

### Added

- The `sync-files` action copies chosen files from another repository or folder into the checkout. It checks every file before it copies any, and describes the changes for `sticky-pr`.

### Fixed

- `push-to-pr` also refuses a path with `.git` in a subfolder or in another case, such as `.GIT`, which is the same folder on macOS and Windows.

## v1.9.0 - 2026-12-26

### Added

- The actions are on npm as `@flavioamurriocs/actions`. A repository that can't use external actions can bundle them into its own `dist/`, with `run` from `@flavioamurriocs/actions/run` and its own `action.yml` files.
- The npm package is also a typed library: `writeFragment`, `readFragments` and a few helpers let your own code add sections to the PR comment or change those of other actions.

### Fixed

- A fragment written to the top of the fragment folder replaces one with the same id from an artifact's subfolder. Before, the file whose path sorted last won.

## v1.8.0 - 2026-12-26

### Added

- `sticky-comment`: `state: pending` posts a notice in the PR comment that a run is in progress, above the old results, and the report replaces it. `state: cancelled` changes that notice when the run is cancelled. The comment now records the run that last wrote to it, so an older run no longer overwrites a newer one of the same workflow.

## v1.7.0 - 2026-12-26

### Added

- `python-dist-check` action: installs each built Python distribution in a clean environment and checks the version it reports, through a console script's `--version` or the package metadata. A tag such as `v2026.01.05` matches `2026.1.5`. It reports every distribution that fails, and lists each one in the job summary.

## v1.6.0 - 2026-12-25

### Added

- `push-to-pr` action: commits regenerated files as github-actions[bot] and pushes them to a pull request's branch, such as a Renovate PR's. It copies the files from a downloaded artifact, stops when the branch moved on, turns git hooks off, and passes the token in a header, so the checkout needs no stored credentials.

## v1.5.0 - 2026-12-25

### Added

- `release-comments` action: after a release, comments on each closed issue that its PRs close, linking the release. By default only PRs with a changie entry count, so the comments match the release notes. A hidden marker keeps a rerun from commenting twice.

## v1.4.1 - 2026-12-25

### Dependencies

- Update dependency fast-xml-parser to v5.12.2

## v1.4.0 - 2026-12-22

### Added

- `junit-report` `label` input: combines a matrix's reports into one section. Each report gets a label from its folder or file name, and each failed test gets one item and one annotation that list its jobs, with each distinct message in the details.

## v1.3.0 - 2026-12-22

### Added

- `coverage-report` action: turns Cobertura XML or LCOV coverage reports into a report fragment with the total and the coverage of the lines the PR changes, with optional minimums and annotations.

### Fixed

- `junit-report` and `coverage-report` annotate up to GitHub's 10 per step. Past that, the tenth annotation also counts the ones left out, which GitHub used to drop without notice. `max-failures` no longer limits annotations.

## v1.2.0 - 2026-12-22

### Added

- `junit-report` action: turns JUnit XML test reports, such as from pytest, Vitest, Jest, Go or Maven, into a report fragment with the counts, failed tests, their output and annotations. `annotate: false` turns the annotations off, such as in all but one matrix job.

## v1.1.0 - 2026-12-21

### Added

- `pre-commit` action: `skip` input with hook ids to skip, one per line, comma-separated, or as a JSON array. The summary names them, and an id that matches no hook gets a warning.

### Changed

- `release` action: `move-major` defaults to `false`, since most projects keep no moving major tag. Set `move-major: true` in GitHub Actions repositories, where users pin `@vX`.

## v1.0.0 - 2026-12-21

### Added

- `pre-commit` action: runs pre-commit or prek, caches hook environments, and writes a report fragment.
- `sticky-comment` action: renders report fragments into one PR comment, edited in place, and into the job summary.
- `changie` action: rolls changie fragments into a release (`batch`) or reads the latest version (`latest`).
- `sticky-pr` action: commits changes to one branch and opens or updates a single PR described by change fragments.
- `release` action: tags a `vX.Y.Z` release, moves the `vX` major tag, and creates the GitHub Release.
- Fragments can set `detailsOpen` to show their details expanded. The `changie` action uses it, so release PRs show their notes.
