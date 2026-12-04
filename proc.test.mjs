import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { parseNetstat, parseLsof, parseSs, spawnApp, pidsOnPort, killTree } from './proc.mjs';

/* ---------- parsers (run on every OS) ---------- */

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

test('parseNetstat finds only the listener on the exact port (any Windows language)', () => {
  assert.deepEqual([...parseNetstat(NETSTAT, 4321)], [46420]);
  assert.deepEqual([...parseNetstat(NETSTAT, 8756)], [27096]);
  assert.deepEqual([...parseNetstat(NETSTAT, 9999)], []);
});

test('parseLsof reads the pid list of `lsof -t`', () => {
  assert.deepEqual([...parseLsof('1234\n5678\n1234\n')], [1234, 5678]);
  assert.deepEqual([...parseLsof('')], []);
});

const SS = `LISTEN 0      511        127.0.0.1:3000       0.0.0.0:*    users:(("node",pid=1234,fd=20))
LISTEN 0      511        127.0.0.1:30000      0.0.0.0:*    users:(("node",pid=999,fd=20))
LISTEN 0      4096            [::]:3000          [::]:*    users:(("node",pid=1234,fd=21),("node",pid=1240,fd=21))
LISTEN 0      128          0.0.0.0:22         0.0.0.0:*
`;

test('parseSs reads `ss -ltnpH` and matches the exact port', () => {
  assert.deepEqual([...parseSs(SS, 3000)].sort(), [1234, 1240]);
  assert.deepEqual([...parseSs(SS, 22)], []); // listener of another user: no pid shown
});

/* ---------- real processes (run on the current OS) ---------- */

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const portOpen = (port) => new Promise((resolve) => {
  const s = net.connect({ host: '127.0.0.1', port });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
});
async function until(fn, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (await fn()) return true;
  return false;
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const serverJs = (port) => `require('http').createServer((q, s) => s.end('ok')).listen(${port}, '127.0.0.1')`;

test('killTree stops a shell command and the server it started', async () => {
  const port = await freePort();
  // through a shell, like the apps: the listener is a grandchild, not proc.pid
  const proc = spawnApp({ command: `"${process.execPath}" -e "${serverJs(port)}"`, cwd: tmpdir(), env: process.env, stdio: 'ignore' });
  assert.ok(await until(() => portOpen(port)), 'server came up');
  const pids = await pidsOnPort(port);
  assert.ok(pids.size > 0, 'pidsOnPort finds the listener');
  await killTree(proc.pid);
  assert.ok(await until(async () => !(await portOpen(port))), 'port closed');
  assert.ok(await until(() => [...pids].every((p) => !alive(p))), 'no process left behind');
});

test('pidsOnPort + killTree stop a server the launcher did not start', async () => {
  const port = await freePort();
  const outsider = spawn(process.execPath, ['-e', serverJs(port)], { stdio: 'ignore' });
  assert.ok(await until(() => portOpen(port)));
  const pids = await pidsOnPort(port);
  assert.ok(pids.has(outsider.pid));
  for (const pid of pids) await killTree(pid);
  assert.ok(await until(async () => !(await portOpen(port))));
});
