import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  devVersion,
  isTestProxyCommand,
  manifestProblems,
  withoutTestProxy,
  withVersion,
  type JsonObject,
} from '../scripts/packageManifest.ts';

/** A manifest shaped like package.json, with test proxy commands in two menu lists. */
function manifest(): JsonObject {
  return {
    name: 'claude-usage-hpee5o',
    version: '0.4.1',
    contributes: {
      commands: [
        { command: 'claudeUsage.refresh', title: 'Claude Usage: Refresh now' },
        { command: 'claudeUsage.testProxy.chooseScenario', title: 'Choose scenario' },
        { command: 'claudeUsage.testProxy.example', title: 'Example' },
        { command: 'claudeUsage.preview', title: 'Claude Usage: Preview colors' },
      ],
      menus: {
        commandPalette: [
          { command: 'claudeUsage.testProxy.chooseScenario', when: 'claudeUsage.testProxy' },
          { command: 'claudeUsage.testProxy.example', when: 'claudeUsage.testProxy' },
        ],
        'view/title': [
          { command: 'claudeUsage.refresh', when: 'view == claudeUsage.usage' },
          { command: 'claudeUsage.testProxy.example', when: 'view == claudeUsage.usage' },
        ],
      },
      configuration: {
        properties: {
          'claudeUsage.pollSeconds': { type: 'number', default: 300 },
          'claudeUsage.timeZone': { type: 'string', enum: ['UTC', 'Europe/Paris'] },
        },
      },
    },
    scripts: { package: 'node scripts/package.ts' },
  };
}

/** The same manifest as written out by hand without any test proxy entry. */
function expectedWithoutTestProxy(): JsonObject {
  return {
    name: 'claude-usage-hpee5o',
    version: '0.4.1',
    contributes: {
      commands: [
        { command: 'claudeUsage.refresh', title: 'Claude Usage: Refresh now' },
        { command: 'claudeUsage.preview', title: 'Claude Usage: Preview colors' },
      ],
      menus: {
        commandPalette: [],
        'view/title': [{ command: 'claudeUsage.refresh', when: 'view == claudeUsage.usage' }],
      },
      configuration: {
        properties: {
          'claudeUsage.pollSeconds': { type: 'number', default: 300 },
          'claudeUsage.timeZone': { type: 'string', enum: ['UTC', 'Europe/Paris'] },
        },
      },
    },
    scripts: { package: 'node scripts/package.ts' },
  };
}

describe('isTestProxyCommand', () => {
  it('matches every command under the test proxy prefix, and only those', () => {
    assert.equal(isTestProxyCommand('claudeUsage.testProxy.chooseScenario'), true);
    assert.equal(isTestProxyCommand('claudeUsage.testProxy.anythingAddedLater'), true);
    assert.equal(isTestProxyCommand('claudeUsage.refresh'), false);
    assert.equal(isTestProxyCommand('claudeUsage.testProxyLike'), false);
  });
});

describe('withoutTestProxy', () => {
  it('drops the test proxy commands and their entries in every menu list', () => {
    assert.deepEqual(withoutTestProxy(manifest()), expectedWithoutTestProxy());
  });

  it('keeps a menu entry that names a test proxy command only as its alt, without the alt', () => {
    const source: JsonObject = {
      contributes: {
        menus: {
          'view/title': [
            {
              command: 'claudeUsage.refresh',
              alt: 'claudeUsage.testProxy.example',
              when: 'view == claudeUsage.usage',
            },
          ],
        },
      },
    };
    const cleaned = withoutTestProxy(source);
    assert.deepEqual(cleaned, {
      contributes: {
        menus: {
          'view/title': [{ command: 'claudeUsage.refresh', when: 'view == claudeUsage.usage' }],
        },
      },
    });
    const entry = (
      ((cleaned.contributes as JsonObject).menus as JsonObject)['view/title'] as JsonObject[]
    )[0];
    assert.deepEqual(Object.keys(entry), ['command', 'when']);
  });

  it('keeps the order of the keys at every level', () => {
    const cleaned = withoutTestProxy(manifest());
    assert.deepEqual(Object.keys(cleaned), ['name', 'version', 'contributes', 'scripts']);
    assert.deepEqual(Object.keys(cleaned.contributes as JsonObject), [
      'commands',
      'menus',
      'configuration',
    ]);
    assert.deepEqual(Object.keys((cleaned.contributes as JsonObject).menus as JsonObject), [
      'commandPalette',
      'view/title',
    ]);
  });

  it('leaves the manifest it is given unchanged', () => {
    const source = manifest();
    withoutTestProxy(source);
    assert.deepEqual(source, manifest());
  });

  it('returns a manifest without contributes as it is', () => {
    assert.deepEqual(withoutTestProxy({ name: 'x', version: '1.0.0' }), {
      name: 'x',
      version: '1.0.0',
    });
  });
});

describe('devVersion', () => {
  it('suffixes the version with the UTC time to the second, as one numeric identifier', () => {
    assert.equal(
      devVersion('0.5.0', new Date('2026-12-09T09:03:05.678+01:00')),
      '0.5.0-dev.20261209080305',
    );
  });

  it('gives a later build a later version', () => {
    const earlier = devVersion('0.5.0', new Date('2026-12-09T09:59:59Z'));
    const later = devVersion('0.5.0', new Date('2026-12-09T10:00:00Z'));
    assert.ok(earlier < later);
  });
});

describe('withVersion', () => {
  it('replaces the version, keeping the order of the keys and the given manifest', () => {
    const source = manifest();
    const changed = withVersion(source, '0.4.1-dev.20261209080305');
    assert.deepEqual(changed, { ...manifest(), version: '0.4.1-dev.20261209080305' });
    assert.deepEqual(Object.keys(changed), Object.keys(source));
    assert.deepEqual(source, manifest());
  });
});

describe('manifestProblems', () => {
  it('finds nothing in the manifest without the test proxy', () => {
    assert.deepEqual(manifestProblems(expectedWithoutTestProxy(), manifest()), []);
  });

  it('names each test proxy command left in the manifest', () => {
    const packaged = expectedWithoutTestProxy();
    const contributes = packaged.contributes as JsonObject;
    (contributes.commands as JsonObject[]).push({
      command: 'claudeUsage.testProxy.example',
      title: 'Example',
    });
    assert.deepEqual(manifestProblems(packaged, manifest()), [
      'Test proxy command left in the manifest: claudeUsage.testProxy.example',
    ]);
  });

  it('names each test proxy menu entry left in the manifest, with its list and index', () => {
    const packaged = expectedWithoutTestProxy();
    const menus = (packaged.contributes as JsonObject).menus as JsonObject;
    (menus['view/title'] as JsonObject[]).push({ command: 'claudeUsage.testProxy.example' });
    (menus.commandPalette as JsonObject[]).push({
      command: 'claudeUsage.testProxy.chooseScenario',
    });
    assert.deepEqual(manifestProblems(packaged, manifest()), [
      'Test proxy menu entry left in the manifest: contributes.menus.commandPalette[0] claudeUsage.testProxy.chooseScenario',
      'Test proxy menu entry left in the manifest: contributes.menus["view/title"][1] claudeUsage.testProxy.example',
    ]);
  });

  it('names a test proxy command left as the alt of a menu entry', () => {
    const packaged = expectedWithoutTestProxy();
    const menus = (packaged.contributes as JsonObject).menus as JsonObject;
    (menus['view/title'] as JsonObject[])[0].alt = 'claudeUsage.testProxy.example';
    assert.deepEqual(manifestProblems(packaged, manifest()), [
      'Test proxy menu entry left in the manifest: contributes.menus["view/title"][0].alt claudeUsage.testProxy.example',
    ]);
  });

  it('names a value that differs, such as an older version', () => {
    const packaged = { ...expectedWithoutTestProxy(), version: '0.4.0' };
    assert.deepEqual(manifestProblems(packaged, manifest()), [
      'The manifest differs from package.json at version: "0.4.0" instead of "0.4.1"',
    ]);
  });

  it('names a missing setting', () => {
    const packaged = expectedWithoutTestProxy();
    const configuration = (packaged.contributes as JsonObject).configuration as JsonObject;
    delete (configuration.properties as JsonObject)['claudeUsage.timeZone'];
    assert.deepEqual(manifestProblems(packaged, manifest()), [
      'The manifest differs from package.json at contributes.configuration.properties["claudeUsage.timeZone"]: missing',
    ]);
  });

  it('names a key that is not in package.json', () => {
    const packaged = { ...expectedWithoutTestProxy(), extra: true };
    assert.deepEqual(manifestProblems(packaged, manifest()), [
      'The manifest differs from package.json at extra: not in package.json',
    ]);
  });

  it('names a missing list entry', () => {
    const packaged = expectedWithoutTestProxy();
    const configuration = (packaged.contributes as JsonObject).configuration as JsonObject;
    const timeZone = (configuration.properties as JsonObject)['claudeUsage.timeZone'] as JsonObject;
    timeZone.enum = ['UTC'];
    assert.deepEqual(manifestProblems(packaged, manifest()), [
      'The manifest differs from package.json at contributes.configuration.properties["claudeUsage.timeZone"].enum[1]: missing',
    ]);
  });

  it('names two keys in another order', () => {
    const { name, version, ...rest } = expectedWithoutTestProxy();
    const packaged = { version, name, ...rest };
    assert.deepEqual(manifestProblems(packaged, manifest()), [
      'The manifest differs from package.json at its root: keys in order version, name, contributes, scripts instead of name, version, contributes, scripts',
    ]);
  });
});
