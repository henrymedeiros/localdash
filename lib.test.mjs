import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listeningPids, validateApps, tailLines } from './lib.mjs';

const NETSTAT = `
Conexões ativas

  Proto  Endereço local         Endereço externo       Estado          PID
  TCP    0.0.0.0:135            0.0.0.0:0              ESCUTANDO       1200
  TCP    127.0.0.1:4321         0.0.0.0:0              ESCUTANDO       46420
  TCP    127.0.0.1:4321         127.0.0.1:51000        ESTABELECIDA    46420
  TCP    127.0.0.1:51000        127.0.0.1:4321         ESTABELECIDA    999
  TCP    127.0.0.1:43210        0.0.0.0:0              ESCUTANDO       555
  TCP    [::1]:8756             [::]:0                 LISTENING       27096
  UDP    0.0.0.0:4321           *:*                                    777
`;

test('listeningPids finds only the listener on the exact port (locale-independent)', () => {
  assert.deepEqual([...listeningPids(NETSTAT, 4321)], [46420]);
  assert.deepEqual([...listeningPids(NETSTAT, 8756)], [27096]);
  assert.deepEqual([...listeningPids(NETSTAT, 9999)], []);
});

test('validateApps accepts a good list and rejects bad entries', () => {
  const ok = [{ id: 'a', name: 'A', cwd: 'C:\\x', command: 'npm start', port: 4321 }];
  assert.equal(validateApps(ok)[0].env.constructor, Object);
  assert.throws(() => validateApps([{ ...ok[0], port: 'x' }]), /port/);
  assert.throws(() => validateApps([{ ...ok[0], id: 'bad id' }]), /id/);
  assert.throws(() => validateApps([ok[0], ok[0]]), /duplicad/);
  assert.throws(() => validateApps({}), /lista/);
});

test('tailLines keeps the last n lines', () => {
  assert.equal(tailLines('1\n2\n3\n4\n', 2), '3\n4');
  assert.equal(tailLines('', 5), '');
});

test('reorderApps follows the given ids and rejects anything but a full permutation', async () => {
  const { reorderApps } = await import('./lib.mjs');
  const apps = ['a', 'b', 'c'].map((id) => ({ id }));
  assert.deepEqual(reorderApps(apps, ['c', 'a', 'b']).map((a) => a.id), ['c', 'a', 'b']);
  assert.throws(() => reorderApps(apps, ['a', 'b']), /ordem/);
  assert.throws(() => reorderApps(apps, ['a', 'b', 'x']), /ordem/);
  assert.throws(() => reorderApps(apps, ['a', 'a', 'b']), /ordem/);
  assert.throws(() => reorderApps(apps, 'abc'), /ordem/);
});
