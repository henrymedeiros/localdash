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
