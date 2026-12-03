# Claude Usage Bars

Two bars, 5-hour session and weekly limit, each showing **usage %** (fill) vs **elapsed time %** of the window (marker).
Green: usage ≤ time. Yellow: up to `warnMargin` points above. Red: beyond.

- Status bar (right): `5h ████┃█░░░░ 62% ⏱40%`. Hover for details, click to refresh.
- Explorer view "Claude Usage": graphic bars (drag it anywhere, e.g. next to the Claude chat).

Reads the OAuth token Claude Code stores in `~/.claude/.credentials.json` (or `$CLAUDE_CONFIG_DIR`) and calls
`https://api.anthropic.com/api/oauth/usage`, the endpoint behind Claude Code's `/usage`. It is undocumented and may change.
The extension never refreshes the token itself; Claude Code does that when you use it.

## Install

Download the `.vsix` from the [latest release](https://github.com/jogrdd/claude-usage-vscode/releases/latest), then in VS Code run **Extensions: Install from VSIX…**, or:

```sh
code --install-extension claude-usage-bars-<version>.vsix
```

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md).
