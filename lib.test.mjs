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
  const found = [
    { cwd: '/p/a', name: 'A', command: 'npm run dev', port: 5173 },
    { cwd: '/p/b', name: 'B', command: 'npm run dev', port: 5173 }, // same port as A
    { cwd: '/p/c', name: 'C', command: 'npm start', port: 4321 },   // port of an existing app
    { cwd: '/p/d', name: 'D', command: '', port: null },             // nothing to run
    { cwd: '/p/e', name: 'E', command: 'npm start', port: 9000 },    // already on the panel
  ];
  const apps = [{ id: 'x', name: 'X', cwd: '/p/x', port: 4321 }, { id: 'e', name: 'E', cwd: '/p/e', port: 9000 }];
  const plan = planScan(found, apps);
  assert.deepEqual(plan.map((p) => [p.name, p.selected, p.clash ?? null]), [
    ['A', true, null],
    ['B', false, 'A'],
    ['C', false, 'X'],
    ['D', false, null],
  ]);
});
