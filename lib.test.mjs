import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateApps, tailLines } from './lib.mjs';

test('validateApps accepts a good list and rejects bad entries', () => {
  const ok = [{ id: 'a', name: 'A', cwd: 'C:\\x', command: 'npm start', port: 4321 }];
  assert.equal(validateApps(ok)[0].env.constructor, Object);
  assert.throws(() => validateApps([{ ...ok[0], port: 'x' }]), /port/);
  assert.throws(() => validateApps([{ ...ok[0], id: 'bad id' }]), /id/);
  assert.throws(() => validateApps([ok[0], ok[0]]), /duplicate/);
  assert.throws(() => validateApps({}), /list/);
});

test('tailLines keeps the last n lines', () => {
  assert.equal(tailLines('1\n2\n3\n4\n', 2), '3\n4');
  assert.equal(tailLines('', 5), '');
});

test('reorderApps follows the given ids and rejects anything but a full permutation', async () => {
  const { reorderApps } = await import('./lib.mjs');
  const apps = ['a', 'b', 'c'].map((id) => ({ id }));
  assert.deepEqual(reorderApps(apps, ['c', 'a', 'b']).map((a) => a.id), ['c', 'a', 'b']);
  const mismatch = { key: 'orderMismatch' };
  assert.throws(() => reorderApps(apps, ['a', 'b']), mismatch);
  assert.throws(() => reorderApps(apps, ['a', 'b', 'x']), mismatch);
  assert.throws(() => reorderApps(apps, ['a', 'a', 'b']), mismatch);
  assert.throws(() => reorderApps(apps, 'abc'), mismatch);
});

test('planScan keeps new projects, skips added ones and flags port clashes', async () => {
  const { planScan } = await import('./lib.mjs');
  const one = (command, port) => ({ services: [{ name: '', dir: '', command, port }] });
  const found = [
    { cwd: '/p/a', name: 'A', ...one('npm run dev', 5173) },
    { cwd: '/p/b', name: 'B', ...one('npm run dev', 5173) }, // same port as A
    { cwd: '/p/c', name: 'C', ...one('npm start', 4321) },   // port of an existing app
    { cwd: '/p/d', name: 'D', ...one('', null) },            // nothing to run
    { cwd: '/p/e', name: 'E', ...one('npm start', 9000) },   // already on the panel
  ];
  const apps = [{ id: 'x', name: 'X', cwd: '/p/x', ...one('x', 4321) }, { id: 'e', name: 'E', cwd: '/p/e', ...one('x', 9000) }];
  const plan = planScan(found, apps);
  assert.deepEqual(plan.map((p) => [p.name, p.selected, p.clash ?? null]), [
    ['A', true, null],
    ['B', false, 'A'],
    ['C', false, 'X'],
    ['D', false, null],
  ]);
});

/* ---------- several services per app ---------- */

test('validateApps turns a legacy single-command app into one service', () => {
  const [a] = validateApps([{ id: 'a', name: 'A', cwd: '/x', command: 'npm start', port: 4321, path: '/app' }]);
  assert.deepEqual(a.services, [{ name: '', command: 'npm start', port: 4321, dir: '' }]);
  assert.equal(a.path, '/app');
  assert.equal('command' in a, false);
  assert.equal('port' in a, false);
});

test('validateApps keeps services, allows watch-only ones, and rejects bad ones', () => {
  const base = { id: 'a', name: 'A', cwd: '/x' };
  const two = [{ name: 'web', command: 'npm run dev', port: 5173 }, { name: 'api', command: '', port: 3001, dir: 'api' }];
  const [a] = validateApps([{ ...base, services: two }]);
  assert.deepEqual(a.services, [{ name: 'web', command: 'npm run dev', port: 5173, dir: '' }, { name: 'api', command: '', port: 3001, dir: 'api' }]);
  assert.throws(() => validateApps([{ ...base, services: [] }]), /service/);
  assert.throws(() => validateApps([{ ...base, services: [{ name: '', command: '', port: 5173 }] }]), /command/);
  assert.throws(() => validateApps([{ ...base, services: [{ name: '', command: 'x', port: 0 }] }]), /port/);
});

test('appState: all up is on, some up is partial, failures and starting win over off', async () => {
  const { appState } = await import('./lib.mjs');
  assert.equal(appState(['on', 'on']), 'on');
  assert.equal(appState(['on', 'off']), 'partial');
  assert.equal(appState(['on', 'error']), 'partial');
  assert.equal(appState(['starting', 'on']), 'starting');
  assert.equal(appState(['error', 'off']), 'error');
  assert.equal(appState(['off', 'off']), 'off');
});

test('planScan checks every service port, inside the project too', async () => {
  const { planScan } = await import('./lib.mjs');
  const svc = (port, command = 'npm run dev') => ({ name: '', command, port, dir: '' });
  const found = [
    { cwd: '/p/shop', name: 'Shop', services: [svc(5173), svc(3001)] },
    { cwd: '/p/blog', name: 'Blog', services: [svc(4000), svc(3001)] }, // api port taken by Shop
    { cwd: '/p/half', name: 'Half', services: [svc(4100), svc(null)] }, // one port unknown
  ];
  assert.deepEqual(planScan(found, []).map((p) => [p.name, p.selected, p.clash ?? null]), [
    ['Shop', true, null],
    ['Blog', false, 'Shop'],
    ['Half', false, null],
  ]);
});
