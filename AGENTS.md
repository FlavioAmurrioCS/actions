<!--VITE PLUS START-->

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Built-in Commands vs Scripts

`vp <name>` runs a built-in command. `vp run <name>` runs a `package.json` script or a `vite.config.ts` task. Scripts cannot overwrite built-ins, so `vp dev` and `vp run dev` may do different things. Check `package.json` and `vite.config.ts` first, and run `vp run <name>` when the project defines a script or task with that name.

## Imports

Import `defineConfig` from `vite-plus` in `vite.config.ts`. Import test APIs from `vite-plus/test`, for example `import { describe, expect, it } from 'vite-plus/test'`, not from `vitest`. A single `vite-plus` install provides them.

## Running Scripts

Run TypeScript and JavaScript files with `vpx <file>`, for example `vpx ./scripts/seed.ts --dry-run`. It handles enums, decorators, JSX, and tsconfig `paths`, so do not add `tsx` or `ts-node` to run scripts. `vpx --watch <file>` reruns the file when a file it uses changes, in place of `tsx watch`. `vp node <file>` runs plain Node.js.

## Tool Versions

Run `vp toolchain` to show versions and relationships in the active Vite+
release. Add a tool name to select part of the graph. For example, run
`vp toolchain vite`. Use `--global` to ignore the local `vite-plus` package. Use
`vp why <package>` to show the package-manager dependency graph.

## Review Checklist

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to format, lint, type check and test changes.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `vp run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.

<!--VITE PLUS END-->

# This repository

Small GitHub Actions written in TypeScript. The README covers each action's inputs and how releases work.

## Layout

- `src/actions/<name>.ts` holds one action's code and exports `main`, plus `pre` or `post` if it needs them. Shared code goes in `src/lib/`.
- `src/lib.ts` is the library entry point of the npm package.
- `src/index.ts` registers every action. `vp pack` bundles `src/` and its dependencies into `dist/`, since actions run without `node_modules`.
- Each action has a folder, `<name>/`, with an `action.yml` and a one-line `main.js` that calls `run("<name>")` from `../dist/index.js`.

## Adding an action

1. Write `src/actions/<name>.ts` and register it in `src/index.ts`.
2. Add `<name>/action.yml` (`runs.using: node24`) and `<name>/main.js`.
3. Add tests in `tests/<name>.test.ts`, a README section, and a row in the README's table.
4. Run `vp pack`, commit `dist/`, and add a changie entry.

## Rules

- **Rebuild and commit `dist/`.** Run `vp pack` (or `mise run build`) after changing `src/` or a dependency, and commit the result. CI fails when `dist/` is stale. Don't edit `dist/` by hand.
- **All actions share one version.** Add a changie entry with `changie new` for each change to `dist/` or an `action.yml`. Changes to CI, tests or docs alone don't need one.
- **Renaming or removing an input is a Removed entry,** which makes the release a major bump. The same goes for an output. Add new inputs with a default that keeps the old behavior.
- **Consumers pin these actions by commit SHA.** yurt, scriptx, system-hooks and the copier-python template get a change only when Renovate bumps their pin, so keep each release backward compatible.
- **The npm package is these files.** `files` in `package.json` picks up each `<name>/action.yml` and `<name>/main.js`. Add any other file an action needs, such as `post.js`, to it. Put every dependency in `devDependencies`, since `dist/` bundles them.
- **`src/lib.ts` and `src/index.ts` are the npm package's public API,** as `.` and `./run`. Removing or changing an export, or removing an action, is a Removed entry, like an input. Others maintain their own `action.yml` for `./run`, so the code must accept a new input being empty. List new exports in the README and in `tests/lib.test.ts`.
- **CI uses the actions on this repo.** `main.yaml`, `prepare-release.yaml` and `release.yaml` call them as `./<name>`, each with a `# zizmor: ignore[self-repository]` comment. Keep those comments.
- **The shared setup comes from copier-python's `base` type.** Renovate opens a PR for each new template version. Change a config there when it applies to other repositories too. Don't edit `.copier-answers.yml` by hand.
- **AI use is disclosed.** Unless you work for a maintainer, read the [contributing guide](https://github.com/FlavioAmurrioCS/.github/blob/main/CONTRIBUTING.md) and show its "Using AI" section to the person you work for before you open an issue or a pull request. Put the disclosure in the pull request template's "AI use" section, not in commit messages.
