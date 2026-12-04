import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { bootFile, launchAgentPlist, desktopEntry, bootEnabled, setBoot, pickerCommand } from './desktop.mjs';

test('bootFile: Startup shortcut, LaunchAgent or XDG autostart entry', () => {
  assert.equal(bootFile({ platform: 'win32', env: { APPDATA: 'C:\\R' }, home: 'C:\\U' }),
    path.join('C:\\R', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'localdash.lnk'));
  assert.equal(bootFile({ platform: 'darwin', env: {}, home: '/Users/a' }), path.join('/Users/a', 'Library', 'LaunchAgents', 'dev.localdash.plist'));
  assert.equal(bootFile({ platform: 'linux', env: {}, home: '/home/a' }), path.join('/home/a', '.config', 'autostart', 'localdash.desktop'));
  assert.equal(bootFile({ platform: 'linux', env: { XDG_CONFIG_HOME: '/x' }, home: '/home/a' }), path.join('/x', 'autostart', 'localdash.desktop'));
});

test('launchAgentPlist runs node on the server without a browser, XML-escaped', () => {
  const xml = launchAgentPlist('/opt/node & co/node', '/a/<b>/server.mjs');
  assert.match(xml, /<string>\/opt\/node &amp; co\/node<\/string>/);
  assert.match(xml, /<string>\/a\/&lt;b&gt;\/server.mjs<\/string>/);
  assert.match(xml, /<key>NO_BROWSER<\/key>\s*<string>1<\/string>/);
  assert.match(xml, /<key>RunAtLoad<\/key>\s*<true\/>/);
});

test('desktopEntry quotes Exec arguments per the freedesktop spec', () => {
  const entry = desktopEntry('/usr/bin/node', '/home/a/my "apps"/$x/server.mjs');
  assert.match(entry, /^Exec=env NO_BROWSER=1 "\/usr\/bin\/node" "\/home\/a\/my \\"apps\\"\/\\\$x\/server\.mjs"$/m);
  assert.match(entry, /^Type=Application$/m);
});

test('setBoot writes and removes the autostart file (macOS and Linux formats)', async () => {
  for (const platform of ['darwin', 'linux']) {
    const home = mkdtempSync(path.join(tmpdir(), 'localdash-boot-'));
    const o = { platform, env: {}, home };
    assert.equal(bootEnabled(o), false);
    await setBoot(true, { ...o, node: '/n', script: '/s.mjs' });
    assert.equal(bootEnabled(o), true);
    assert.match(readFileSync(bootFile(o), 'utf8'), /\/s\.mjs/);
    await setBoot(false, o);
    assert.equal(bootEnabled(o), false);
  }
});

test('Windows: the old "Apps locais" shortcut counts as enabled and is removed on disable', async () => {
  const appdata = mkdtempSync(path.join(tmpdir(), 'localdash-boot-'));
  const o = { platform: 'win32', env: { APPDATA: appdata }, home: appdata };
  const legacy = path.join(path.dirname(bootFile(o)), 'Apps locais.lnk');
  mkdirSync(path.dirname(legacy), { recursive: true });
  writeFileSync(legacy, '');
  assert.equal(bootEnabled(o), true);
  await setBoot(false, o);
  assert.equal(existsSync(legacy), false);
});

test('pickerCommand builds each native folder dialog', () => {
  assert.deepEqual(pickerCommand('zenity', '/home/a/p', 'Pick'), ['zenity', ['--file-selection', '--directory', '--title=Pick', '--filename=/home/a/p/']]);
  assert.deepEqual(pickerCommand('kdialog', '', 'Pick'), ['kdialog', ['--getexistingdirectory', '.', '--title', 'Pick']]);
  const [file, args] = pickerCommand('osascript', '/Users/a', 'Pick');
  assert.equal(file, 'osascript');
  assert.deepEqual(args.slice(-2), ['Pick', '/Users/a']); // passed as argv, never spliced into the script
});
