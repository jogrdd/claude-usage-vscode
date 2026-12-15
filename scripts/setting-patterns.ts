// Writes the patterns the Settings editor checks the `claudeUsage.dayHours` and
// `claudeUsage.dateExceptions` settings with, and the messages it shows for a value that does not
// match, into package.json.
// Usage: node scripts/setting-patterns.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { OTHER_DAYS, dayHoursPattern } from '../src/dayHours.ts';
import { dateExceptionItemPattern, dateExceptionValuePattern } from '../src/dateExceptions.ts';
import { DAYS } from '../src/weekDays.ts';

const DAY_HOURS_MESSAGE =
  'Blocks H[:MM]-H[:MM] separated by commas, each ending at or after its start hour, such as ' +
  '09:00-12:30, 13:30-18:00.';
const DATE_EXCEPTION_MESSAGE =
  'A weight such as 0 or 0.5, work hours such as 09:00-12:30, 13:30-18:00 (each block ending at ' +
  'or after its start hour), or both, weight first: 0.5 | 09:00-12:00.';

/** A string the Settings editor checks with a pattern. */
interface Checked {
  type: 'string';
  pattern: string;
  patternErrorMessage: string;
}

const pkgUrl = new URL('../package.json', import.meta.url);
const pkg = JSON.parse(readFileSync(pkgUrl, 'utf8')) as {
  contributes: {
    configuration: {
      properties: {
        'claudeUsage.dayHours': { properties: Record<string, Partial<Checked>> };
        'claudeUsage.dateExceptions': { patternProperties: Record<string, Checked> };
      };
    };
  };
};
const { properties } = pkg.contributes.configuration;

const days = properties['claudeUsage.dayHours'].properties;
const hours = dayHoursPattern();
for (const key of [OTHER_DAYS, ...DAYS]) {
  days[key].pattern = hours;
  days[key].patternErrorMessage = DAY_HOURS_MESSAGE;
}

const value = dateExceptionValuePattern();
properties['claudeUsage.dateExceptions'].patternProperties = {
  [dateExceptionItemPattern()]: {
    type: 'string',
    pattern: value,
    patternErrorMessage: DATE_EXCEPTION_MESSAGE,
  },
};

writeFileSync(pkgUrl, JSON.stringify(pkg, null, 2) + '\n');
console.log(
  `Day hours: a pattern of ${hours.length} characters for ${DAYS.length + 1} keys. ` +
    `Date exceptions: a value pattern of ${value.length} characters.`,
);
