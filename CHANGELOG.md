# actions Change Log

## v1.0.0 - 2026-12-21

### Added

- `pre-commit` action: runs pre-commit or prek, caches hook environments, and writes a report fragment.
- `sticky-comment` action: renders report fragments into one PR comment, edited in place, and into the job summary.
- `changie` action: rolls changie fragments into a release (`batch`) or reads the latest version (`latest`).
- `sticky-pr` action: commits changes to one branch and opens or updates a single PR described by change fragments.
- `release` action: tags a `vX.Y.Z` release, moves the `vX` major tag, and creates the GitHub Release.
- Fragments can set `detailsOpen` to show their details expanded. The `changie` action uses it, so release PRs show their notes.
