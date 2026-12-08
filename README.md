# Claude Usage

> **Unofficial.** This extension is not made, endorsed or supported by Anthropic. Claude is a trademark of Anthropic.

Two bars, 5-hour session and weekly limit, each showing **usage %** (fill) vs **elapsed time %** of the window (marker).

![The two bars in the status bar and in the Claude Usage view, with the details of the weekly limit on hover](resources/0.4.1/screenshot.png)

- White: usage at or below elapsed time.
- Green: ahead of elapsed time by at most `yellowThreshold` (default 15%).
- Yellow: ahead by at most `redThreshold` (default 50%).
- Red: further ahead.

By default (`thresholdBase: remaining`) the thresholds are a percentage of the time left in the window, so they tighten
as the reset nears: with 60% elapsed, 15% of the remaining 40 allows 6 points ahead. Set `thresholdBase` to `total` to
count them in points of the whole window instead.

If you use Claude less on some days, give each day of the week a weight in `dayWeights`: the weekly elapsed time then
grows at your pace, and the colors compare your usage with the share of your week actually done. With the weekend at
`0.5`, a weekend day counts half a weekday; `0` leaves a day out, and the elapsed time stands still on it. Days run from
midnight to midnight in the time zone VS Code shows times in, as the Claude Usage view reports it once it has been
opened, or in the one chosen in the `timeZone` list, such as `Europe/Paris`, or in a fixed offset such as `+01:00` typed
in settings.json. In the Claude Usage view, the weekly bar is split into its days, each as wide as its share of the
week, so you see which day the elapsed-time line is in.

To count only your work hours, give each day its hours in `dayHours`, as blocks such as `09:00-12:30, 13:30-18:00`: the
weekly elapsed time then grows only inside them and stands still in between. A typical setup is `Other days` at
`09:00-18:00`, with `Saturday` and `Sunday` empty (`""`) for no work; `Other days` applies to every day not listed. In
the Claude Usage view, the weekly bar marks the gaps between the blocks of a day, and the 5-hour session bar hatches its
time outside your hours, so you see how much of the session you can still use today; its numbers stay those of the
whole 5 hours. Hours and `dayWeights` can be combined, each block then counting its day's weight times its length, but
they are usually used one at a time: together they can be confusing. When they leave nothing to count, they fall back and
the weekly tooltip shows ⚠ Day weight/hours misconfiguration: with every weight 0, every day weighs 1; with no day that
has hours, every day counts from midnight to midnight; with no day that has both a weight and hours, every day weighs 1
from midnight to midnight.

To see the colors your thresholds give, click **Preview the colors** under the threshold settings, or run
**Claude Usage: Preview colors**. Both bars run through a whole window with fake usage in one minute, then show your
real usage again; click the status bar to end the preview sooner.

![The bars during the color preview, with the time left and how to end it on hover](resources/0.4.1/screenshot-preview.png)

The status bar (right by default) shows `5h ████│█░░░░ 62% ⏱40%`. Hover for details, click to refresh. The bar, the
usage % and the elapsed time % can each be hidden in the settings (`statusBar.showBar`, `statusBar.showUsage`,
`statusBar.showTime`). Move it to the left side with `statusBar.alignment`, and past other extensions' items with
`statusBar.priority` (the higher, the further left). An item you hid from the status bar's right-click menu shows again
after a move. Run **Claude Usage: Choose bar style** to try the bar styles live in the status bar (`statusBar.barStyle`).

![The bar style list, each style drawn next to its name](resources/0.4.1/screenshot-styles.png)

The "Claude Usage" view, in the secondary side bar (right), shows graphic bars. Drag it anywhere, e.g. under the Claude
Code chat; VS Code remembers where you put it. Before VS Code 1.106 the view is in the Explorer. Set `view.design` to
`compact` for one line per window, at most half the height, with the details on hover.

Set `hideUnstartedSession` to hide the 5-hour session, in the status bar and the view, while none is running.

## How it gets the usage

The extension asks Claude Code itself: it runs `claude -p /usage`, the same report as `/usage` in Claude Code, and reads
the two lines about the session and the week. It never reads your Claude login and never calls Anthropic's servers
itself. `/usage` sends nothing to the model and costs no usage; the extension runs it without your hooks or MCP
servers, and without adding a session to your history.

When it cannot reach its servers, Claude Code still answers, with the last usage it saved. The extension also asks for
its debug log, which tells fresh numbers from saved ones: saved numbers count as a failed refresh, and the usage shown
keeps its time. Numbers another Claude Code read a few seconds earlier show the time they were read. When the log does
not say, the time reads `fetched ≤ 15:18:07` in the view and `fetched ≥ 3 min ago` on hover.

The session and the week each keep their own time. When Claude Code answers with a reset time that has already passed,
that window's numbers are out of date: it keeps its last usage and time, and shows `⚠ reset passed · not updated` in
place of its reset. The other window still follows the answer, its time marked `≤`. When every reset has passed, the
extension shows an error and each window gets the warning.

**Claude Usage: Show request log** lists the last 10 requests, with what each one read or why it failed, and the clicks
that made none; pick one to see everything Claude Code printed.

- **Requirements**: Claude Code signed in with a Claude plan (Pro, Max…). An API key login has no plan limits to show.
  A Claude Code too old to print its debug log (`--debug-to-stderr`) still shows the usage, as `fetched ≤`.
- **Which `claude`**: the one that comes with the Claude Code extension, else `claude` on the PATH. Set
  `claudePath` to use another one.
- **How often**: every `pollSeconds` (default 120 s), once for all open VS Code windows that use the same Claude login.
  They share the result through `claude-usage-hpee5o/` in Claude Code's config folder (`~/.claude`, or
  `$CLAUDE_CONFIG_DIR`). Dev containers that mount the same Claude config volume share it too.

The report and the debug log are meant to be read by people, not programs: a new Claude Code version may word them
differently. The extension then shows an error, or `fetched ≤`, until it is updated.

## Compatibility

Tested on Linux only, including in dev containers. There the extension runs in the container and uses the Claude Code
installed in it. macOS and Windows should work but have not been tried: please
[open an issue](https://github.com/jogrdd/claude-usage-vscode/issues) if something goes wrong.

## Install

Search for **Claude Usage jogrdd** in the Extensions view, or install it from the
[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=jogrdd.claude-usage-hpee5o).

You can also download the `.vsix` from the [latest release](https://github.com/jogrdd/claude-usage-vscode/releases/latest), then in VS Code run **Extensions: Install from VSIX…**, or:

```sh
code --install-extension claude-usage-hpee5o-<version>.vsix
```

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md).
