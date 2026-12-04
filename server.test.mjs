// End to end: the real server, a real app, on whatever OS runs the tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('add, start, restart and stop an app through the HTTP API', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'localdash-e2e-'));
  writeFileSync(path.join(home, 'apps.json'), '[]');
  const [panel, appPort] = [await freePort(), await freePort()];
  const B = `http://127.0.0.1:${panel}`;
  const srv = spawn(process.execPath, [fileURLToPath(new URL('server.mjs', import.meta.url))], {
    env: { ...process.env, LOCALDASH_HOME: home, LOCALDASH_PORT: String(panel), NO_BROWSER: '1' },
    stdio: 'ignore',
  });
  const call = (p, body) => fetch(B + p, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Launcher': '1', 'X-Lang': 'en', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const state = async () => (await (await call('/api/status')).json())[0]?.state;
  const until = async (want) => { for (let i = 0; i < 50 && (await state()) !== want; i++) await sleep(200); return state(); };
  try {
    for (let i = 0; i < 50; i++) { try { await call('/api/status'); break; } catch { await sleep(100); } }

    const js = `require('http').createServer((q, s) => s.end('hi')).listen(${appPort}, '127.0.0.1'); console.log('up')`;
    const add = await call('/api/apps', { name: 'Dummy', cwd: home, command: `"${process.execPath}" -e "${js}"`, port: appPort, autostart: false });
    assert.equal(add.status, 200, await add.clone().text());
    const { id } = await add.json();

    const bad = await call('/api/apps', { name: 'Clash', cwd: home, command: 'x', port: appPort });
    assert.equal((await bad.json()).error, `Port ${appPort} is already used by "Dummy".`);

    await call(`/api/start?id=${id}`, null);
    assert.equal(await until('on'), 'on');
    assert.equal(await (await fetch(`http://127.0.0.1:${appPort}/`)).text(), 'hi');
    assert.equal(await (await call(`/api/log?id=${id}`)).text(), 'up');
    assert.ok(existsSync(path.join(home, 'logs', `${id}.log`)), 'log lives in the config folder');

    await call(`/api/restart?id=${id}`, null);
    assert.equal(await until('on'), 'on');

    await call(`/api/stop?id=${id}`, null);
    assert.equal(await state(), 'off');
  } finally {
    srv.kill();
  }
});

test('an app with several services starts, reports and stops them together', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'localdash-e2e-'));
  writeFileSync(path.join(home, 'apps.json'), '[]');
  const [panel, web, api, extra] = [await freePort(), await freePort(), await freePort(), await freePort()];
  const B = `http://127.0.0.1:${panel}`;
  const srv = spawn(process.execPath, [fileURLToPath(new URL('server.mjs', import.meta.url))], {
    env: { ...process.env, LOCALDASH_HOME: home, LOCALDASH_PORT: String(panel), NO_BROWSER: '1' },
    stdio: 'ignore',
  });
  const call = (p, body) => fetch(B + p, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Launcher': '1', 'X-Lang': 'en', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const node = (port, word) => `"${process.execPath}" -e "require('http').createServer((q, s) => s.end('${word}')).listen(${port}, '127.0.0.1'); console.log('${word} up')"`;
  const app = async () => (await (await call('/api/status')).json())[0];
  try {
    for (let i = 0; i < 50; i++) { try { await call('/api/status'); break; } catch { await sleep(100); } }

    const same = await call('/api/apps', { name: 'Twice', cwd: home, services: [{ command: 'a', port: web }, { command: 'b', port: web }] });
    assert.equal((await same.json()).error, `Port ${web} appears twice in this app.`);

    const add = await call('/api/apps', {
      name: 'Shop', cwd: home, autostart: false,
      services: [
        { name: 'web', command: node(web, 'web'), port: web },
        { name: 'api', command: node(api, 'api'), port: api },
        { name: 'extra', command: '', port: extra }, // watch-only, never comes up
      ],
    });
    assert.equal(add.status, 200, await add.clone().text());
    const { id } = await add.json();

    await call(`/api/start?id=${id}`, null);
    for (let i = 0; i < 50 && (await app()).state !== 'partial'; i++) await sleep(200);
    const up = await app();
    assert.equal(up.state, 'partial');
    assert.deepEqual(up.services.map((s) => s.state), ['on', 'on', 'off']);
    assert.equal(up.url, `http://127.0.0.1:${web}/`);
    assert.equal(await (await fetch(`http://127.0.0.1:${api}/`)).text(), 'api');
    assert.equal(await (await call(`/api/log?id=${id}&s=1`)).text(), 'api up');

    await call(`/api/stop?id=${id}`, null);
    assert.deepEqual((await app()).services.map((s) => s.state), ['off', 'off', 'off']);
  } finally {
    srv.kill();
  }
});
