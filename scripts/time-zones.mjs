// Writes the time zones offered by the `claudeUsage.timeZone` setting into package.json: every
// zone of the tz database's zone1970.tab under its current name, plus UTC, after "" (Automatic).
// Usage: node scripts/time-zones.mjs [path/to/zone1970.tab]
import { readFileSync, writeFileSync } from 'node:fs';

const source = process.argv[2] ?? '/usr/share/zoneinfo/zone1970.tab';
const zones = readFileSync(source, 'utf8')
  .split('\n')
  .filter((line) => line && !line.startsWith('#'))
  .map((line) => line.split('\t')[2]);
const names = [...new Set([...zones, 'UTC'])].sort();

const pkgUrl = new URL('../package.json', import.meta.url);
const pkg = JSON.parse(readFileSync(pkgUrl, 'utf8'));
pkg.contributes.configuration.properties['claudeUsage.timeZone'].enum = ['', ...names];
writeFileSync(pkgUrl, JSON.stringify(pkg, null, 2) + '\n');
console.log(`${names.length} time zones written from ${source}`);
