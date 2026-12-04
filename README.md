# Claude Usage Bars

> **Unofficial.** This extension is not made, endorsed or supported by Anthropic. Claude is a trademark of Anthropic.

Two bars, 5-hour session and weekly limit, each showing **usage %** (fill) vs **elapsed time %** of the window (marker).

- White: usage at or below elapsed time.
- Green: ahead of elapsed time by at most `yellowThreshold` (default 15%).
- Yellow: ahead by at most `redThreshold` (default 50%).
- Red: further ahead.

By default (`thresholdBase: remaining`) the thresholds are a percentage of the time left in the window, so they tighten
as the reset nears: with 60% elapsed, 15% of the remaining 40 allows 6 points ahead. Set `thresholdBase` to `total` to
count them in points of the whole window instead.

To see the colors your thresholds give, click **Preview the colors** under the threshold settings, or run
**Claude Usage: Preview colors**. Both bars run through a whole window with fake usage in one minute, then show your
real usage again; click the status bar to end the preview sooner.

- Status bar (right by default): `5h ████│█░░░░ 62% ⏱40%`. Hover for details, click to refresh. The bar, the usage % and
  the elapsed time % can each be hidden in the settings (`statusBar.showBar`, `statusBar.showUsage`, `statusBar.showTime`).
  Run **Claude Usage: Choose bar style** to try the bar styles live in the status bar (`statusBar.barStyle`).
  Move it to the left side with `statusBar.alignment`, and past other extensions' items with `statusBar.priority`
  (the higher, the further left). An item you hid from the status bar's right-click menu shows again after a move.
- View "Claude Usage" in the secondary side bar (right): graphic bars. Drag it anywhere, e.g. under the Claude Code
  chat; VS Code remembers where you put it. Before VS Code 1.106 the view is in the Explorer.

Reads the OAuth token Claude Code stores in `~/.claude/.credentials.json` (or `$CLAUDE_CONFIG_DIR`) and calls
`https://api.anthropic.com/api/oauth/usage`, the endpoint behind Claude Code's `/usage`. It is undocumented and may change.
The usage is fetched every `pollSeconds` (default 120 s) once for all open VS Code windows that read the same
credentials, which share the result through `claude-usage-bars/` next to the credentials file. Dev containers that
mount the same Claude config volume share it too.
The extension never refreshes the token itself; Claude Code does that when you use it.

## Install

Search for **Claude Usage Bars** in the Extensions view, or install it from the
[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=jogrdd.claude-usage-bars).

You can also download the `.vsix` from the [latest release](https://github.com/jogrdd/claude-usage-vscode/releases/latest), then in VS Code run **Extensions: Install from VSIX…**, or:

```sh
code --install-extension claude-usage-bars-<version>.vsix
```

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md).
