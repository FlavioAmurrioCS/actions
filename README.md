# `actions`

Small, reusable GitHub Actions ("Lego pieces") written in TypeScript.

```yaml
- uses: FlavioAmurrioCS/actions/<name>@v1
```

## Actions

| Action                          | Description                                                                   |
| ------------------------------- | ----------------------------------------------------------------------------- |
| [`hello`](hello/)               | Greet someone and output the greeting.                                        |
| [`cleanup-demo`](cleanup-demo/) | Demo of `pre`/`main`/`post` steps: creates a temp file, removes it in `post`. |

### `hello`

```yaml
- id: hello
  uses: FlavioAmurrioCS/actions/hello@v1
  with:
    who-to-greet: Mona # default: World
- run: echo "$GREETING at $TIME"
  env:
    GREETING: ${{ steps.hello.outputs.greeting }}
    TIME: ${{ steps.hello.outputs.time }}
```

### `cleanup-demo`

```yaml
- id: demo
  uses: FlavioAmurrioCS/actions/cleanup-demo@v1
  with:
    content: hello # optional
- run: cat "${{ steps.demo.outputs.path }}" # the file is deleted when the job ends
```

## How it works

- `src/actions/<name>.ts` contains each action's code and exports `pre`, `main`
  and/or `post`.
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

Tools are pinned in `mise.toml` (Node 24, pnpm, Vite+).

```sh
vp install
vp check   # format, lint, type check
vp test
vp pack    # build dist/ (commit the result; CI fails when it is stale)
```

## Releasing

All actions share one version. Tag a release, then move the major tag:

```sh
git tag v1.2.3 && git push origin v1.2.3
git tag -f v1 && git push -f origin v1
```
