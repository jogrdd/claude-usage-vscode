# Contributing

## Setup

Open the folder in VS Code and choose **Reopen in Container**. The dev container installs Node 24 and the recommended extensions, then runs `npm ci`.

Without the container: Node 24 (see `.nvmrc`), then `npm ci`.

## Develop

Press **F5** (_Run Extension_). It starts the watch build (esbuild + `tsc --watch`) and opens an Extension Development Host window with the extension loaded. After a code change, run **Developer: Reload Window** in that window.

To check the colors and the reset without waiting hours, run **Claude Usage: Preview colors**: every window runs from reset to reset through white, green, yellow and red. The simulated curve is `SIM_CURVE` in [`src/usage.ts`](src/usage.ts).

| Script              | What it does                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------ |
| `npm run build`     | Bundle `src/extension.ts` and the view's script `src/webview.ts` into `dist/` (sourcemaps) |
| `npm run watch`     | Same, rebuilding on change                                                                 |
| `npm run typecheck` | Type-check `src/`, `test/` and `scripts/` with `tsc` (no output)                           |
| `npm run lint`      | ESLint                                                                                     |
| `npm run format`    | Prettier, rewriting files                                                                  |
| `npm test`          | Unit tests (`node --test`, Node's native TypeScript support)                               |
| `npm run check`     | Everything CI checks: typecheck, lint, format, tests                                       |
| `npm run package`   | Build in production mode and write the `.vsix`, without the test proxy commands (below)    |

Code that needs no `vscode` API (computations, formatting) goes in [`src/usage.ts`](src/usage.ts), the days of the week, the hours of the session bar and their time zone in [`src/weekDays.ts`](src/weekDays.ts), the format of a day's work hours in [`src/dayHours.ts`](src/dayHours.ts), the dates with their own weight and hours in [`src/dateExceptions.ts`](src/dateExceptions.ts), the content of the Claude Usage view in [`src/view.ts`](src/view.ts), how its bars move in [`src/glide.ts`](src/glide.ts), the content of the status bar items in [`src/statusBar.ts`](src/statusBar.ts), and the answers of the test proxy (below) in [`src/testProxy.ts`](src/testProxy.ts), so it can be unit-tested in plain Node. Tests live in `test/*.test.ts`.

The list of the **Time Zone** setting is a snapshot of the tz database in `package.json`. To refresh it, run `node scripts/time-zones.mjs`: it reads `/usr/share/zoneinfo/zone1970.tab` (present in the dev container), or the `zone1970.tab` whose path you give it, and keeps every zone under its current name, plus `UTC`.

The patterns the Settings editor checks each day of the **Day Hours** setting and each row of the **Date Exceptions** setting with are written into `package.json` from [`src/dayHours.ts`](src/dayHours.ts) and [`src/dateExceptions.ts`](src/dateExceptions.ts). After changing a format there, run `node scripts/setting-patterns.ts`; a test fails while `package.json` holds another pattern.

`npm run package` suffixes the version of the `.vsix` with the UTC build time, such as `0.5.0-dev.20261209143205`, so installing it in VS Code never reuses the version of a release or an earlier build, nor its caches. Only the Release workflow packages with `--release`. To try a packaged build in your own VS Code: `code --install-extension claude-usage-hpee5o-<version>.vsix`.

The test proxy commands are declared in `package.json` for the Extension Development Host only. `npm run package` ([`scripts/package.ts`](scripts/package.ts)) leaves them and every menu reference to them out of the `.vsix`: it backs up `package.json` to `out/package.json.backup`, writes it without them while `vsce` packages, then puts the original bytes back, even when `vsce` fails or the run is stopped with Ctrl-C. It then reads the manifest back from the `.vsix` and fails, deleting the `.vsix`, if a test proxy command or a menu reference to one is left in it or if anything else differs from `package.json`, the version aside. A run killed before it could restore (`kill -9`, crash) leaves the backup: the next run refuses to start, deleting only a `.vsix` left at its output path, until you check `package.json` and restore it with `mv out/package.json.backup package.json`.

### Test proxy

In the Extension Development Host, the extension does not run `claude`: a test proxy answers each `/usage` request, 0.5 to 1.5 s later, with the scenario chosen through **Claude Usage (test proxy): Choose scenario**. Like Claude Code, it answers as JSON or as the text of `/usage`, whichever the extension asks for. Everything after the run is the code that runs in use. A beaker icon in the status bar marks this mode, and the tooltip names the scenario. Choosing a scenario makes no request: click the status bar to make one. Except in passthrough, usage is requested every 20 s; **Set poll interval** changes it (whole seconds, 10 or more; empty for 20 s). Passthrough requests it at the `claudeUsage.pollSeconds` setting, as in use.

| Scenario             | What the proxy answers                                                                       |
| -------------------- | -------------------------------------------------------------------------------------------- |
| Simulated success    | The simulated report, with a debug log saying the usage endpoint answered (the default)      |
| Passthrough          | What the real `claude` answers                                                               |
| Snapshot             | The report, read by another Claude Code process 37 s before                                  |
| Snapshot without age | The report, read by another Claude Code process, without its age                             |
| Endpoint failed      | The report, with a log saying the endpoint could not be reached: a failure                   |
| Rate limited         | The report, with a log saying the endpoint refused the request for 60 s: a failure           |
| Answer without usage | The report, with a log saying the endpoint answered without usage: a failure                 |
| Silent log           | The report, with a log that says neither: unconfirmed usage (`fetched ≤`)                    |
| Format changed       | JSON with other names, then the report with an unknown reset time and log: the format alert  |
| Text only            | An error to the request for JSON, then the report when asked for the text                    |
| Old Claude Code      | Refuses `--debug-to-stderr` (exit code 1) and JSON; without them, the report with no log     |
| Signed out           | An error result: `Invalid API key · Please run /login`                                       |
| Timed out            | Killed by the timeout                                                                        |
| Not found            | The failure of a missing `claude`                                                            |
| Custom               | `custom-scenario.stdout` and `custom-scenario.stderr`, read at each call (see below), code 0 |

By default the simulated report shows a 5-hour session that has not started, 0 % with no reset, and 6 % for the week, with a reset 4 days after each call. **Set session usage** and **Set weekly usage** take a % from 0 to 100. **Set session reset** and **Set weekly reset** take a date and time in your time zone (`2026-12-08 18:00`) or an offset from now (`+2h10`, `-10m`), kept as that time once it has passed; `none` gives a session that has not started: no reset, and its usage becomes 0 %; setting its usage then starts it, with a reset 5 hours later. Empty restores the default.

The development host keeps its shared state, the proxy's settings and the custom files in a folder of its own, `development` in the extension's global storage, for example `~/.config/Code/User/globalStorage/jogrdd.claude-usage-hpee5o/development` on Linux, or `~/.vscode-server/data/User/globalStorage/jogrdd.claude-usage-hpee5o/development` in the dev container. The **Custom** line of the scenario list shows its path. The custom scenario prints each file as it is; with one of them missing, it exits with code 1 and that output is empty.

Like Claude Code, the proxy prints a debug log only when asked for it with `--debug-to-stderr`. Without it, every scenario, the custom one included, answers with nothing on standard error. A window that has met **Old Claude Code** asks without it until it is reloaded, so every scenario then reads as unconfirmed (`fetched ≤`). Likewise, one that has met it or **Text only** asks only for the text.

**Reset testing environment** deletes the files the extension writes in that folder (not the custom files), restores the proxy's defaults, and starts every development host window over.

## CI

- **CI** ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)): on every push to `main` and every pull request, runs the checks and uploads the `.vsix`, written by `npm run package`, as a workflow artifact (kept 30 days).
- **Release** ([`.github/workflows/release.yml`](.github/workflows/release.yml)): on a `vX.Y.Z` tag, checks that the tag matches `package.json`, packages the `.vsix` with `npm run package -- --release` (nothing is published if its check fails), publishes it to the Visual Studio Marketplace and attaches it to a new GitHub Release. It signs in to the Marketplace through [Trusted Publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension) (OIDC, no stored token): the `jogrdd` publisher has a policy for this repository and `release.yml`. Renaming the workflow file breaks publishing until the policy is updated.
- **Format watch** ([`.github/workflows/format-watch.yml`](.github/workflows/format-watch.yml)): every day, checks that the latest Claude Code still gives what the extension reads, and keeps one issue about what it no longer does (see below).

### Format watch

The workflow downloads the latest Claude Code and Agent SDK from npm and uses no Claude login, so it never sees real usage. It checks:

- the type the Agent SDK declares for the usage as JSON: a field renamed, removed or of another type;
- the answers of `claude` without a login to the extension's two requests: options, request, wrapping and debug log format;
- the texts of the debug log and of the `/usage` report the extension looks for, searched in the binary. A text found there may no longer be printed.

It cannot see another format of the reset times in the report, nor JSON that differs from its declared type. For those, the extension alerts its users.

There is one issue at most, labeled `format-watch`. It is opened at the first finding, updated with a comment when the list changes, and closed when nothing is left. Nothing is written while the list stays the same. Close it yourself to ignore its findings: another one is opened only for something else.

To try it, run the workflow by hand with **simulate**, then without: the first run opens an issue, the second one closes it. When the check itself breaks, such as on another package layout, the workflow fails and opens no issue. GitHub disables scheduled workflows after 60 days without activity in the repository.

After a change in what the extension reads, update [`scripts/formatWatch.ts`](scripts/formatWatch.ts) with it.

## Release

1. Move the `Unreleased` entries in [`CHANGELOG.md`](CHANGELOG.md) under the new version. At the bottom of the file, add the link of the new version and start the `unreleased` one from it.
2. `npm version <patch|minor|major>`: bumps `package.json`, commits and creates the `vX.Y.Z` tag. The Marketplace only accepts `major.minor.patch`: no suffix such as `-beta.1`.
3. `git push --follow-tags`. The Release workflow does the rest.

## AI-assisted development

This project is developed with the help of AI coding agents: code, tests, tooling and documentation may be written by an agent, under the maintainer's direction. Commits carry no AI co-author trailer; this note serves as the disclosure.
