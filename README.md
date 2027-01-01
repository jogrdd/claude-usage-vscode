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
week, so you see which day the elapsed-time line is in; the 5-hour session bar is split into clock hours the same way.

To count only your work hours, give each day its hours in `dayHours`, as blocks such as `09:00-12:30, 13:30-18:00`: the
weekly elapsed time then grows only inside them and stands still in between. `Other days` applies to every day not
listed, and a value that is not valid counts as the whole day. The hours give the shape of a day and `dayWeights` how
much it counts: a day off is a day of weight `0`. A typical setup is `Other days` at `09:00-18:00`, with `Saturday` and
`Sunday` at `0` in `dayWeights`. In the Claude Usage view, the weekly bar marks the gaps between the blocks of a day, and
the 5-hour session bar hatches its time that does not count, outside your hours or on a day off, so you see how much of
the session you can still use today; its numbers stay those of the whole 5 hours. Hours can be combined with weights
other than `0` and `1`, each block then counting its day's weight times its length, but together they can be confusing.

For a day off, a half day or holidays, add rows to `dateExceptions` instead of changing your week. Each row is a date
such as `2026-12-24` or a range such as `2026-12-24..2027-01-01`, both dates included, with a weight, work hours, or
both, weight first: `0` for a day off, `09:00-12:00` for a half day, `0.5 | 09:00-12:00` for a half day that counts
half. The part left out keeps what the date would have otherwise, so hours alone on a weekend day of weight `0` leave it
off: give it `1 | 09:00-12:00` to count it. Where rows overlap, the one that starts last wins on each date, then the one
that ends first, so a day inside a holiday range can have a row of its own. Once a row's last date lies before the
current week and session, the row is removed from your settings by itself. When nothing in a week counts, such as during
holidays or with every day at weight `0`, its elapsed time is 100% from its start, so the bar stays white whatever your
usage.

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

The "Claude Usage" view, in the secondary side bar (right), shows graphic bars. To put it under the Claude Code chat,
run **View: Move View**, pick **Claude Usage**, then **Claude Code** under "Secondary Side Bar": a
[VS Code bug](https://github.com/microsoft/vscode/issues/144122) can prevent dragging it there. VS Code remembers where
you put it. Before VS Code 1.106 the view is in the Explorer. Set `view.design` to `compact` for one line per window, at
most half the height, with the details on hover.

Set `hideUnstartedSession` to hide the 5-hour session, in the status bar and the view, while none is running.

## How it gets the usage

The extension asks Claude Code itself: it runs `claude` and asks it for the usage as data, the way the Claude Code
extension does. When Claude Code does not give it that way, which Anthropic calls experimental, the extension runs
`claude -p /usage` and reads the session and the week in the same report as `/usage` in Claude Code. It never reads your
Claude login and never calls Anthropic's servers itself. Neither request sends anything to the model or costs any
usage; the extension runs them without your hooks or MCP servers, and without adding a session to your history.

When it cannot reach its servers, Claude Code still answers, with the last usage it saved. The extension also asks for
its debug log, which tells fresh numbers from saved ones: saved numbers count as a failed refresh, and the usage shown
keeps its time. Numbers another Claude Code read a few seconds earlier show the time they were read. When nothing says
how fresh they are, the time reads `fetched ≤ 15:18:07` in the view and `fetched ≥ 3 min ago` on hover.

Anthropic's servers may refuse a request when they get too many for your account. The extension then waits as long as
Claude Code does, at least `pollSeconds`, and shows a warning only if the usage was already 10 minutes old when the
request was refused.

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
- **How often**: every `pollSeconds` (default 300 s), once for all open VS Code windows that use the same Claude login.
  They share the result through `claude-usage-hpee5o/` in Claude Code's config folder (`~/.claude`, or
  `$CLAUDE_CONFIG_DIR`). Dev containers that mount the same Claude config volume share it too.

The usage data, the report and the debug log are not documented, and a new Claude Code version may change them. The
extension watches for it: when it can no longer read a limit, a reset time or how fresh the numbers are, a bug icon and
**Claude Usage** show in red in the status bar. Hover over it to report it on GitHub in a filled issue, which you read
and send yourself, or to view, copy or ignore the report. The report holds the versions, your system and the lines about
the usage, without your name, folders, plugins or skills. **Claude Usage: Report a change in what Claude Code prints**
makes the same report when the extension missed the change.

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
