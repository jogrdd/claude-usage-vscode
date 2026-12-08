// Writes the pattern the Settings editor checks each day of the `claudeUsage.dayHours` setting
// with, and the message it shows for a value that does not match, into package.json.
// Usage: node scripts/day-hours-pattern.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { OTHER_DAYS, dayHoursPattern } from '../src/dayHours.ts';
import { DAYS } from '../src/weekDays.ts';

const DAY_HOURS_MESSAGE =
  'Blocks H[:MM]-H[:MM] separated by commas, each ending at or after its start hour, such as ' +
  '09:00-12:30, 13:30-18:00. Empty for no work hours.';

/** The keys of the setting, as package.json declares them. */
type DayKeys = Record<string, { pattern?: string; patternErrorMessage?: string }>;

const pkgUrl = new URL('../package.json', import.meta.url);
const pkg = JSON.parse(readFileSync(pkgUrl, 'utf8')) as {
  contributes: { configuration: { properties: Record<string, { properties: DayKeys }> } };
};
const days = pkg.contributes.configuration.properties['claudeUsage.dayHours'].properties;
const pattern = dayHoursPattern();
for (const key of [OTHER_DAYS, ...DAYS]) {
  days[key].pattern = pattern;
  days[key].patternErrorMessage = DAY_HOURS_MESSAGE;
}
writeFileSync(pkgUrl, JSON.stringify(pkg, null, 2) + '\n');
console.log(`Pattern of ${pattern.length} characters written for ${DAYS.length + 1} keys`);
