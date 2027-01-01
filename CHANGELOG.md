# Changelog

All notable changes to this extension are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.10.0] - 2026-12-30

### Added

- Status bar alert when Claude Code changes what it prints in a way the extension cannot read.
- **Report a change in what Claude Code prints** command: a filled GitHub issue to review and send, or to copy.

### Changed

- Usage read as data from Claude Code, with the text of `/usage` as a fallback.
- Usage asked every 5 minutes by default instead of 2.
- No warning when usage requests are rate limited, unless the usage shown is over 10 minutes old.

### Fixed

- Useless retries while usage requests are rate limited.

## [0.9.0] - 2026-12-26

### Changed

- Bars of the view glide to their new position instead of jumping, except on a reset.

### Fixed

- Weekly reset time missing when it falls in the next year.

## [0.8.0] - 2026-12-14

### Added

- Dates and date ranges with their own weight and work hours, such as holidays.

### Changed

- A week where nothing counts shows as fully elapsed, instead of as an even week.

## [0.7.0] - 2026-12-13

### Added

- Session bar split into clock hours, as the weekly bar is into days.

## [0.6.1] - 2026-12-13

### Fixed

- README screenshots of a published version changing with later versions.
- README screenshots needlessly included in the package.

## [0.6.0] - 2026-12-09

### Added

- `dayHours` setting: work hours of each day for the weekly elapsed time.
- Session time outside work hours hatched.
- Marks on the weekly bar where a day's work hours pause.

## [0.5.0] - 2026-12-07

### Added

- **Show request log** command: the last 10 requests and what Claude Code answered.

### Changed

- The fetched time shows `≤` or `≥` when Claude Code does not say how fresh the usage is.
- A passed reset time now shows a warning on its window, and the other window keeps updating.
- The session and the week each show their own fetched time.

### Fixed

- Old usage shown as just fetched when Claude Code could not refresh it.
- Test proxy commands listed by the installed extension.

## [0.4.1] - 2026-12-05

### Changed

- VS Code windows share the usage through a folder named after the extension identifier.

### Fixed

- Square left end of the weekly bar in the Claude Usage view when the week resets just before midnight.

## [0.4.0] - 2026-12-05

### Added

- Option to hide the 5-hour session while none is running.
- Compact design for the Claude Usage view.
- Weights for each day of the week, so the weekly pace follows your own rhythm.
- Choice of time zone for those days.
- Weekly bar split into days in the Claude Usage view.

### Changed

- The Claude Usage view takes two lines per window instead of three, and no longer shows the pace in points.
- The view shows only "Loading…" until the first usage is read.

## [0.3.2] - 2026-12-04

### Added

- Availability on the Visual Studio Marketplace.
- Choice of the status bar side and position.
- Separate names for the 5-hour and weekly items in the status bar's right-click menu, to hide them one at a time.
- Choice of the Claude Code the usage comes from.

### Changed

- New extension identifier.
- Usage read from Claude Code's `/usage` report instead of your Claude login.
- Retries less and less often after an error, up to once an hour, with a link to the details.
- Warning icon in the status bar when the usage cannot be read.
- Weekly reset time shown in days, such as "6.2 days".

### Removed

- Commands to set and clear a token by hand, and the setting for the credentials file path.

## [0.1.0-beta.3] - 2026-12-04

### Added

- Extension icon.

### Changed

- The Claude Usage view moves to its own tab in the right side bar (VS Code 1.106 and later).

## [0.1.0-beta.2] - 2026-12-04

### Changed

- Usage fetched once for all VS Code windows, including dev containers that share the Claude config folder.
- Longer waits between retries when the server rejects too many requests, up to an hour.

### Fixed

- Last update time shown in UTC in dev containers.

## [0.1.0-beta.1] - 2026-12-03

First beta.

### Added

- Status bar and Explorer view showing 5-hour and weekly usage against elapsed time.
- Bar colors from white to green, yellow and red as usage gets ahead of time.
- Adjustable yellow and red thresholds.
- One-minute preview of the bar colors.
- Options to hide the bar, the usage % or the elapsed time % in the status bar.
- Choice of bar styles for the status bar.

[unreleased]: https://github.com/jogrdd/claude-usage-vscode/compare/v0.10.0...HEAD
[0.10.0]: https://github.com/jogrdd/claude-usage-vscode/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/jogrdd/claude-usage-vscode/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/jogrdd/claude-usage-vscode/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/jogrdd/claude-usage-vscode/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/jogrdd/claude-usage-vscode/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/jogrdd/claude-usage-vscode/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/jogrdd/claude-usage-vscode/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/jogrdd/claude-usage-vscode/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/jogrdd/claude-usage-vscode/compare/v0.3.2...v0.4.0
[0.3.2]: https://github.com/jogrdd/claude-usage-vscode/compare/v0.1.0-beta.3...v0.3.2
[0.1.0-beta.3]: https://github.com/jogrdd/claude-usage-vscode/compare/v0.1.0-beta.2...v0.1.0-beta.3
[0.1.0-beta.2]: https://github.com/jogrdd/claude-usage-vscode/compare/v0.1.0-beta.1...v0.1.0-beta.2
[0.1.0-beta.1]: https://github.com/jogrdd/claude-usage-vscode/releases/tag/v0.1.0-beta.1
