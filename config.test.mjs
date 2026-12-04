import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { configDir, loadApps } from './config.mjs';

test('configDir follows each OS convention and honors LOCALDASH_HOME', () => {
  const win = configDir({ platform: 'win32', env: { APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, home: 'C:\\Users\\a' });
  assert.equal(win, path.join('C:\\Users\\a\\AppData\\Roaming', 'localdash'));
  assert.equal(configDir({ platform: 'darwin', env: {}, home: '/Users/a' }), path.join('/Users/a', 'Library', 'Application Support', 'localdash'));
  assert.equal(configDir({ platform: 'linux', env: {}, home: '/home/a' }), path.join('/home/a', '.config', 'localdash'));
  assert.equal(configDir({ platform: 'linux', env: { XDG_CONFIG_HOME: '/x' }, home: '/home/a' }), path.join('/x', 'localdash'));
  assert.equal(configDir({ platform: 'linux', env: { LOCALDASH_HOME: '/custom' }, home: '/home/a' }), '/custom');
});

const tmp = () => mkdtempSync(path.join(tmpdir(), 'localdash-'));
const APP = { id: 'a', name: 'A', cwd: '/x', command: 'npm start', port: 4321 };

test('loadApps starts empty when there is no config yet', () => {
  const dir = tmp();
  assert.deepEqual(loadApps(path.join(dir, 'apps.json'), path.join(dir, 'missing.json')), []);
  assert.ok(existsSync(path.join(dir, 'apps.json')), 'creates the file so the user can find it');
});

test('loadApps brings over the old apps.json once and never overwrites the new one', () => {
  const dir = tmp();
  const legacy = path.join(dir, 'old.json');
  const file = path.join(dir, 'conf', 'apps.json');
  writeFileSync(legacy, JSON.stringify([APP]));
  assert.equal(loadApps(file, legacy)[0].id, 'a');
  assert.equal(JSON.parse(readFileSync(file, 'utf8'))[0].id, 'a');
  writeFileSync(legacy, JSON.stringify([{ ...APP, id: 'changed' }]));
  assert.equal(loadApps(file, legacy)[0].id, 'a');
});
