# Contributing

## Setup

Open the folder in VS Code and choose **Reopen in Container**. The dev container installs Node 24 and the recommended extensions, then runs `npm ci`.

Without the container: Node 24 (see `.nvmrc`), then `npm ci`.

## Develop

Press **F5** (_Run Extension_). It starts the watch build (esbuild + `tsc --watch`) and opens an Extension Development Host window with the extension loaded. After a code change, run **Developer: Reload Window** in that window.

To check the colors and the reset without waiting hours, choose **Run Extension (simulated usage)** in the Run and Debug view, then F5. The extension makes no request and shows fake data with accelerated time: the 5-hour window runs from reset to reset in 30 s and the weekly one in 60 s, going through white, green, yellow and red. After its first reset, the 5-hour window stays unstarted (0%, no reset time) for 10 s, to check **Hide Unstarted Session**. Once the weekly window has reset, reading the usage fails for as long as a 5-hour window lasts: the error shows with its countdown to the retry and its **Show details** link, which opens an example of the error report. Then a new cycle starts. A beaker icon in the status bar marks this mode; click the status bar to restart both windows from reset, which also ends a failure. Change the duration with `CLAUDE_USAGE_SIMULATE` in [`.vscode/launch.json`](.vscode/launch.json). The simulated curve is `SIM_CURVE` in [`src/usage.ts`](src/usage.ts). The variable has no effect in an installed extension. Users get the same simulation for one cycle, without the failure, through **Claude Usage: Preview colors**.

| Script              | What it does                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------ |
| `npm run build`     | Bundle `src/extension.ts` and the view's script `src/webview.ts` into `dist/` (sourcemaps) |
| `npm run watch`     | Same, rebuilding on change                                                                 |
| `npm run typecheck` | Type-check `src/` and `test/` with `tsc` (no output)                                       |
| `npm run lint`      | ESLint                                                                                     |
| `npm run format`    | Prettier, rewriting files                                                                  |
| `npm test`          | Unit tests (`node --test`, Node's native TypeScript support)                               |
| `npm run check`     | Everything CI checks: typecheck, lint, format, tests                                       |
| `npm run package`   | Build in production mode and write the `.vsix`                                             |

Code that needs no `vscode` API (computations, formatting) goes in [`src/usage.ts`](src/usage.ts), the days of the week and their time zone in [`src/weekDays.ts`](src/weekDays.ts), and the content of the Claude Usage view in [`src/view.ts`](src/view.ts), so it can be unit-tested in plain Node. Tests live in `test/*.test.ts`.

The list of the **Time Zone** setting is a snapshot of the tz database in `package.json`. To refresh it, run `node scripts/time-zones.mjs`: it reads `/usr/share/zoneinfo/zone1970.tab` (present in the dev container), or the `zone1970.tab` whose path you give it, and keeps every zone under its current name, plus `UTC`.

To try a packaged build in your own VS Code: `code --install-extension claude-usage-hpee5o-<version>.vsix`.

## CI

- **CI** ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)): on every push to `main` and every pull request, runs the checks and uploads the `.vsix` as a workflow artifact (kept 30 days).
- **Release** ([`.github/workflows/release.yml`](.github/workflows/release.yml)): on a `vX.Y.Z` tag, checks that the tag matches `package.json`, packages the `.vsix`, publishes it to the Visual Studio Marketplace and attaches it to a new GitHub Release. It signs in to the Marketplace through [Trusted Publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension) (OIDC, no stored token): the `jogrdd` publisher has a policy for this repository and `release.yml`. Renaming the workflow file breaks publishing until the policy is updated.

## Release

1. Move the `Unreleased` entries in [`CHANGELOG.md`](CHANGELOG.md) under the new version.
2. `npm version <patch|minor|major>`: bumps `package.json`, commits and creates the `vX.Y.Z` tag. The Marketplace only accepts `major.minor.patch`: no suffix such as `-beta.1`.
3. `git push --follow-tags`. The Release workflow does the rest.

## AI-assisted development

This project is developed with the help of AI coding agents: code, tests, tooling and documentation may be written by an agent, under the maintainer's direction. Commits carry no AI co-author trailer; this note serves as the disclosure.
