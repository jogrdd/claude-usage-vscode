// The manifest written into the .vsix: package.json without the test proxy's commands, which run
// only in the Extension Development Host. No I/O, so it can be unit-tested.

export type Json = null | boolean | number | string | Json[] | JsonObject;
export type JsonObject = { [key: string]: Json };

const TEST_PROXY_PREFIX = 'claudeUsage.testProxy.';

export function isTestProxyCommand(id: string): boolean {
  return id.startsWith(TEST_PROXY_PREFIX);
}

function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The test proxy command an entry of `contributes.commands` declares, if any. */
function testProxyCommandOf(entry: Json): string | undefined {
  return isObject(entry) && typeof entry.command === 'string' && isTestProxyCommand(entry.command)
    ? entry.command
    : undefined;
}

function withoutTestProxyCommands(commands: Json): Json {
  return Array.isArray(commands)
    ? commands.filter((entry) => testProxyCommandOf(entry) === undefined)
    : commands;
}

type MenuReference = { field: 'command' | 'alt'; command: string };

/**
 * The test proxy commands a menu entry refers to: through `command`, the one it runs, or `alt`,
 * the one it runs with Alt held.
 */
function testProxyMenuReferences(entry: Json): MenuReference[] {
  if (!isObject(entry)) return [];
  return (['command', 'alt'] as const).flatMap((field) => {
    const id = entry[field];
    return typeof id === 'string' && isTestProxyCommand(id) ? [{ field, command: id }] : [];
  });
}

/**
 * A menu list without the entries that run a test proxy command. An entry that only names one
 * in `alt` stays, without its `alt`, since the command it runs is not a test proxy one.
 */
function withoutTestProxyMenuReferences(entries: Json): Json {
  if (!Array.isArray(entries)) return entries;
  return entries.flatMap((entry): Json[] => {
    const fields = testProxyMenuReferences(entry).map((reference) => reference.field);
    if (fields.includes('command')) return [];
    if (fields.includes('alt') && isObject(entry)) {
      return [Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'alt'))];
    }
    return [entry];
  });
}

/** Replaces the value of `key`, keeping the order of the keys. */
function withValue(object: JsonObject, key: string, change: (value: Json) => Json): JsonObject {
  return Object.fromEntries(
    Object.entries(object).map(([k, value]) => [k, k === key ? change(value) : value]),
  );
}

/**
 * A copy of the manifest without the test proxy commands and without any menu reference to
 * them. Everything else, emptied lists and key order included, stays as it is.
 */
export function withoutTestProxy(manifest: JsonObject): JsonObject {
  return withValue(manifest, 'contributes', (contributes) => {
    if (!isObject(contributes)) return contributes;
    const cleaned = withValue(contributes, 'commands', withoutTestProxyCommands);
    return withValue(cleaned, 'menus', (menus) =>
      isObject(menus)
        ? Object.fromEntries(
            Object.entries(menus).map(([list, entries]) => [
              list,
              withoutTestProxyMenuReferences(entries),
            ]),
          )
        : menus,
    );
  });
}

/**
 * The version of a build that is not a release: `version` suffixed with the UTC time `at`, to the
 * second, such as 0.5.0-dev.20261209143205. The time is a single numeric identifier, as semver
 * refuses a leading zero in one, which 09 for 9 a.m. would be on its own.
 */
export function devVersion(version: string, at: Date): string {
  return `${version}-dev.${at.toISOString().replace(/\D/g, '').slice(0, 14)}`;
}

/** A copy of the manifest with another version, keeping the order of the keys. */
export function withVersion(manifest: JsonObject, version: string): JsonObject {
  return withValue(manifest, 'version', () => version);
}

function childPath(path: string, key: string | number): string {
  if (typeof key === 'number') return `${path}[${key}]`;
  if (!/^[A-Za-z_$][\w$]*$/.test(key)) return `${path}[${JSON.stringify(key)}]`;
  return path === '' ? key : `${path}.${key}`;
}

function differs(path: string, what: string): string {
  return `The manifest differs from package.json at ${path === '' ? 'its root' : path}: ${what}`;
}

/** The first place where `actual` differs from `expected`, depth first, or undefined. */
function firstDifference(actual: Json, expected: Json, path: string): string | undefined {
  if (Array.isArray(actual) && Array.isArray(expected)) {
    for (let i = 0; i < Math.max(actual.length, expected.length); i++) {
      if (i >= actual.length) return differs(childPath(path, i), 'missing');
      if (i >= expected.length) return differs(childPath(path, i), 'not in package.json');
      const difference = firstDifference(actual[i], expected[i], childPath(path, i));
      if (difference !== undefined) return difference;
    }
    return undefined;
  }
  if (isObject(actual) && isObject(expected)) {
    const actualKeys = Object.keys(actual);
    const expectedKeys = Object.keys(expected);
    const missing = expectedKeys.find((key) => !Object.hasOwn(actual, key));
    if (missing !== undefined) return differs(childPath(path, missing), 'missing');
    const extra = actualKeys.find((key) => !Object.hasOwn(expected, key));
    if (extra !== undefined) return differs(childPath(path, extra), 'not in package.json');
    if (actualKeys.some((key, i) => key !== expectedKeys[i])) {
      return differs(
        path,
        `keys in order ${actualKeys.join(', ')} instead of ${expectedKeys.join(', ')}`,
      );
    }
    for (const key of expectedKeys) {
      const difference = firstDifference(actual[key], expected[key], childPath(path, key));
      if (difference !== undefined) return difference;
    }
    return undefined;
  }
  const scalar = (value: Json) => !isObject(value) && !Array.isArray(value);
  if (scalar(actual) && scalar(expected) && actual === expected) return undefined;
  return differs(path, `${JSON.stringify(actual)} instead of ${JSON.stringify(expected)}`);
}

/**
 * What is wrong with the manifest found in a .vsix, given the package.json it was packaged
 * from: each test proxy command and menu reference to one left in it, or else its first difference from
 * package.json without the test proxy. Empty when the manifest is the one expected.
 */
export function manifestProblems(packaged: JsonObject, source: JsonObject): string[] {
  const problems: string[] = [];
  const contributes = packaged.contributes;
  if (isObject(contributes)) {
    if (Array.isArray(contributes.commands)) {
      for (const entry of contributes.commands) {
        const command = testProxyCommandOf(entry);
        if (command !== undefined)
          problems.push(`Test proxy command left in the manifest: ${command}`);
      }
    }
    if (isObject(contributes.menus)) {
      for (const [list, entries] of Object.entries(contributes.menus)) {
        if (!Array.isArray(entries)) continue;
        entries.forEach((entry, i) => {
          const path = childPath(childPath('contributes.menus', list), i);
          for (const { field, command } of testProxyMenuReferences(entry)) {
            problems.push(
              `Test proxy menu entry left in the manifest: ${field === 'command' ? path : childPath(path, field)} ${command}`,
            );
          }
        });
      }
    }
  }
  if (problems.length > 0) return problems;
  const difference = firstDifference(packaged, withoutTestProxy(source), '');
  return difference === undefined ? [] : [difference];
}
