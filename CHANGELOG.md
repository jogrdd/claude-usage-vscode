# Changelog

All notable changes to this extension are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- The weekly bar of the Claude Usage view is rounded again on its left end when the week resets just before midnight.

### Changed

- Shared usage directory

## [0.4.0] - 2026-12-05

### Added

- A setting to hide the 5-hour session while none is running (`hideUnstartedSession`). The weekly limit always shows.
- A compact design for the Claude Usage view (`view.design`): one line per window, at most half the height, with the details on hover.
- A weight for each day of the week (`dayWeights`): the weekly elapsed time grows at your own pace, so a quiet weekend no longer makes the weekly bar look ahead or behind. It applies to the status bar, the colors and the view.
- A setting for the time zone of those days (`timeZone`), chosen from a list. By default it is the one VS Code shows times in.
- The Claude Usage view splits the weekly bar into its days, each as wide as its weight, labeled in the detailed design.

### Changed

- The Claude Usage view takes two lines per window instead of three: the name, the time until reset and the usage on the first, the bar on the second. The pace in points now shows only in the status bar tooltip.
- Before the first usage is read, the view shows only "Loading…".

## [0.3.2] - 2026-12-04

### Added

- The extension is available on the Visual Studio Marketplace.
- You can choose which side of the status bar shows the usage, and move it before or after the items of other extensions.
- Each status bar item now has its own name in the status bar's right-click menu, so you can hide the 5-hour or the weekly one alone.
- A setting to choose which Claude Code the usage comes from (`claudePath`).

### Changed

- The extension's identifier is now `jogrdd.claude-usage-hpee5o`. If you installed an earlier `.vsix`, uninstall it first: VS Code sees the new one as a different extension.
- The extension now gets the usage from Claude Code itself, the same report as its `/usage` command. It no longer reads your Claude login.
- When the usage cannot be read, whatever the reason, the extension tries again less and less often, up to once an hour. The error comes with a link to the details of what went wrong.
- A warning icon in the status bar flags an error, even when the last usage is still shown, since it may be out of date.
- The time until the weekly limit resets reads in days, such as "6.2 days", instead of "6d4h".

### Removed

- The commands to set and clear a token by hand, and the setting for the path of Claude Code's credentials file.

## [0.1.0-beta.3] - 2026-12-04

### Added

- An icon for the extension in the Extensions view.

### Changed

- The Claude Usage view now has its own tab in the side bar on the right instead of sitting in the Explorer. You can drag it under the Claude Code chat, and VS Code remembers where you put it. Before VS Code 1.106 the view stays in the Explorer.

## [0.1.0-beta.2] - 2026-12-04

### Changed

- Open VS Code windows share the usage: it is fetched once per interval for all of them instead of once per window, and a new window shows it at once. Dev containers that mount the same Claude config folder share it too.
- When the server keeps refusing requests because there are too many, the extension waits a little longer each time, up to an hour, and shows when it will try again.

### Fixed

- In a dev container, the time of the last update showed in UTC. The Explorer view now shows it in your time zone, and the status bar tooltip shows how long ago it was.

## [0.1.0-beta.1] - 2026-12-03

First beta.

### Added

- Status bar and Explorer view showing 5-hour and weekly usage against elapsed time.
- The bars stay white while usage keeps pace with time, then turn green, yellow and red the further usage gets ahead.
- Adjustable yellow and red thresholds, as a share of the time left in the window or of the whole window.
- A one-minute preview of the bar colors with your thresholds, from the threshold settings or the command palette.
- Settings to hide the bar, the usage % or the elapsed time % in the status bar.
- A choice of bar styles for the status bar, to try out live with **Claude Usage: Choose bar style**.
