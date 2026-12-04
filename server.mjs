import http from 'node:http';
import net from 'node:net';
import { readFileSync, writeFileSync, renameSync, openSync, closeSync, mkdirSync, existsSync, rmSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { validateApps, tailLines, detectProject, appState, planScan, PART_DIRS, parseEnv, formatEnv, makeId, reorderApps, PYTHON_ENTRIES } from './lib.mjs';
import { configDir, loadApps, loadSettings, saveSettings } from './config.mjs';
import { t, pickLang } from './messages.mjs';
import { bootEnabled, setBoot, pickFolder, pickerKind } from './desktop.mjs';
import { spawnApp, pidsOnPort, killTree, openUrl } from './proc.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.LOCALDASH_PORT ?? 4300);
const HOST = '127.0.0.1';
const URL_SELF = `http://${HOST}:${PORT}/`;
const CONFIG = configDir();
const LOGS = path.join(CONFIG, 'logs');
mkdirSync(LOGS, { recursive: true });

const APPS_FILE = path.join(CONFIG, 'apps.json');
// the Windows-only version kept apps.json next to the code
let apps = loadApps(APPS_FILE, path.join(ROOT, 'apps.json'));
const SETTINGS_FILE = path.join(CONFIG, 'settings.json');
let settings = loadSettings(SETTINGS_FILE); // { projectsDir }
/** `${appId}#${serviceIndex}` -> { proc, exitCode, starting } */
const runtime = new Map();
const rt = (id) => {
  if (!runtime.has(id)) runtime.set(id, { proc: null, exitCode: null, starting: false });
  return runtime.get(id);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** The first service keeps the plain `<id>.log` name (what single-service apps always had). */
const logFile = (id, i = 0) => path.join(LOGS, i ? `${id}.${i}.log` : `${id}.log`);
const key = (app, i) => `${app.id}#${i}`;

class UserError extends Error {
  /** @param {string} key a text in messages.mjs @param {Record<string, unknown>} [params] */
  constructor(key, params = {}) { super(key); this.key = key; this.params = params; }
}

function saveApps(next) {
  const valid = validateApps(next);
  const tmp = APPS_FILE + '.tmp';
  writeFileSync(tmp, JSON.stringify(valid, null, 2) + '\n');
  renameSync(tmp, APPS_FILE);
  apps = valid;
}

function portOpen(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: HOST, port });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(600, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

async function startApp(app, lang = 'en') {
  await Promise.all(app.services.map((svc, i) => startService(app, svc, i, lang)));
}

/** Starts one service unless it has no command (watch-only), is already running or its port is taken. */
async function startService(app, svc, i, lang) {
  const r = rt(key(app, i));
  if (!svc.command || r.starting || (r.proc && r.proc.exitCode === null) || (await portOpen(svc.port))) return;
  const cwd = path.resolve(app.cwd, svc.dir);
  const fd = openSync(logFile(app.id, i), 'w');
  if (!existsSync(cwd)) {
    writeFileSync(fd, t(lang, 'logFolderNotFound', { path: cwd }) + '\n');
    closeSync(fd);
    r.exitCode = -1;
    return;
  }
  const proc = spawnApp({
    command: svc.command,
    cwd,
    // Python block-buffers stdout when it goes to a file, so prints would never show in the log
    env: { ...process.env, PYTHONUNBUFFERED: '1', ...app.env },
    stdio: ['ignore', fd, fd],
  });
  closeSync(fd);
  Object.assign(r, { proc, exitCode: null, starting: true });
  // ignore exits of a process we already stopped on purpose
  proc.on('exit', (code) => {
    if (r.proc !== proc) return;
    r.exitCode = code ?? 1;
    r.starting = false;
  });
  proc.on('error', () => {
    if (r.proc !== proc) return;
    r.exitCode = -1;
    r.starting = false;
  });
}

async function stopApp(app) {
  await Promise.all(app.services.map(async (svc, i) => {
    const r = rt(key(app, i));
    const proc = r.proc;
    r.proc = null;
    if (proc && proc.exitCode === null) await killTree(proc.pid);
    // also whatever is listening on the port (started outside localdash, or by another service's command)
    for (const pid of await pidsOnPort(svc.port)) await killTree(pid);
    for (let n = 0; n < 20 && (await portOpen(svc.port)); n++) await sleep(250);
    Object.assign(r, { starting: false, exitCode: null });
  }));
}

async function restartApp(app, lang) {
  await stopApp(app);
  await startApp(app, lang);
}

/** Running, starting or failed: what "Restart all" should touch (stopped apps stay stopped). */
async function isActive(app) {
  const states = await serviceStates(app);
  return states.some((st) => st !== 'off');
}

/** on / starting / error / off for each service. A watch-only service is "starting" while its app starts. */
async function serviceStates(app) {
  const ups = await Promise.all(app.services.map((svc) => portOpen(svc.port)));
  const rs = app.services.map((_, i) => rt(key(app, i)));
  rs.forEach((r, i) => { if (ups[i]) r.starting = false; });
  const appStarting = rs.some((r) => r.starting);
  return app.services.map((svc, i) => {
    if (ups[i]) return 'on';
    if (rs[i].starting || (!svc.command && appStarting)) return 'starting';
    return rs[i].exitCode !== null ? 'error' : 'off';
  });
}

async function status() {
  return Promise.all(
    apps.map(async (a) => {
      const states = await serviceStates(a);
      return {
        ...a,
        envText: formatEnv(a.env),
        url: `http://${HOST}:${a.services[0].port}${a.path}`,
        state: appState(states),
        services: a.services.map((svc, i) => ({ ...svc, state: states[i], url: `http://${HOST}:${svc.port}/` })),
      };
    }),
  );
}

/* ---------- adding / editing apps ---------- */

const DETECT_FILES = [
  'package.json', 'Procfile', 'manage.py', 'README.md', 'readme.md', 'run.bat',
  'vite.config.ts', 'vite.config.js', 'vite.config.mjs',
  ...PYTHON_ENTRIES,
  'server.js', 'server.mjs', 'server.ts', 'index.js', 'index.mjs',
  'server/index.ts', 'server/index.js', 'server/config.ts', 'server/config.js', 'src/server.ts', 'src/server.js',
];

/** What detection sees in one folder (without the folder name). @param {string} dir */
function readForDetect(dir) {
  const files = {};
  for (const rel of DETECT_FILES) {
    const p = path.join(dir, rel);
    if (existsSync(p) && statSync(p).size < 300_000) files[rel] = readFileSync(p, 'utf8');
  }
  const entries = readdirSync(dir);
  return { files, entries, htmlFiles: entries.filter((f) => /\.html?$/i.test(f)).sort() };
}

const allPorts = () => apps.flatMap((a) => a.services.map((s) => s.port));

/** @param {string} cwd @param {number[]} [usedPorts] ports a static server must avoid */
function detect(cwd, usedPorts = allPorts()) {
  if (!cwd || !existsSync(cwd) || !statSync(cwd).isDirectory()) throw new UserError('folderNotFound');
  const root = readForDetect(cwd);
  const subs = {};
  for (const d of PART_DIRS) {
    const p = path.join(cwd, d);
    if (root.entries.includes(d) && statSync(p).isDirectory()) subs[d] = readForDetect(p);
  }
  return detectProject({ folder: path.basename(cwd), root, subs, usedPorts });
}

const SKIP_DIRS = new Set(['node_modules', 'venv', '__pycache__']);

/** readdir, but also for the root of a `subst` drive: Node fails on "P:\" there, while "P:" works. */
function readDir(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    if (/^[a-z]:[\\/]$/i.test(dir)) return readdirSync(dir.slice(0, 2), { withFileTypes: true });
    throw e;
  }
}

/** Project-looking subfolders of `dir` (not hidden, not dependency folders, not localdash itself). */
function subfolders(dir) {
  return readDir(dir)
    .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !SKIP_DIRS.has(d.name) && path.join(dir, d.name) !== ROOT)
    .map((d) => path.join(dir, d.name));
}

/** Every subfolder of `dir` with what detection makes of it, as a checklist (see planScan). */
function scan(dir) {
  if (!dir || !existsSync(dir) || !statSync(dir).isDirectory()) throw new UserError('folderNotFound');
  dir = path.resolve(dir);
  const found = [];
  const used = allPorts(); // grows, so each plain-HTML folder gets its own static port
  for (const cwd of subfolders(dir).slice(0, 200)) {
    try {
      const d = detect(cwd, used);
      found.push({ cwd, ...d });
      for (const svc of d.services) if (svc.port) used.push(svc.port);
    } catch { /* unreadable folder */ }
  }
  settings = { ...settings, projectsDir: dir };
  saveSettings(SETTINGS_FILE, settings);
  return { dir, items: planScan(found, apps) };
}

function folderSuggestions() {
  if (!settings.projectsDir) return [];
  try {
    return subfolders(settings.projectsDir)
      .filter((p) => !apps.some((a) => path.resolve(a.cwd) === path.resolve(p)));
  } catch {
    return [];
  }
}


/** Adds or edits an app from the form (services: [{ name, command, port, dir }], or a single command + port). */
function saveApp(body) {
  const env = parseEnv(String(body.envText ?? ''));
  const rawServices = Array.isArray(body.services) ? body.services : [{ name: '', command: body.command, port: body.port, dir: '' }];
  const services = rawServices.map((svc) => ({
    name: String(svc.name ?? '').trim(),
    command: String(svc.command ?? '').trim(),
    port: Number(svc.port),
    dir: String(svc.dir ?? '').trim().replace(/^[\\/]+|[\\/]+$/g, ''),
  }));
  const entry = {
    name: String(body.name ?? '').trim(),
    description: String(body.description ?? '').trim(),
    cwd: String(body.cwd ?? '').trim(),
    path: '/' + String(body.path ?? '').trim().replace(/^\/+/, ''),
    autostart: body.autostart !== false,
    env,
    services,
  };
  if (!entry.name) throw new UserError('nameRequired');
  if (!entry.cwd || !existsSync(entry.cwd)) throw new UserError('folderNotFound');
  if (!services.some((svc) => svc.command)) throw new UserError('commandRequired');
  const seen = new Set();
  for (const { port } of services) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UserError('portInvalid');
    if (port === PORT) throw new UserError('portIsPanel', { port: PORT });
    if (seen.has(port)) throw new UserError('portTwice', { port });
    seen.add(port);
    const other = apps.find((a) => a.id !== body.id && a.services.some((svc) => svc.port === port));
    if (other) throw new UserError('portTaken', { port, name: other.name });
  }

  if (body.id) {
    const i = apps.findIndex((a) => a.id === body.id);
    if (i < 0) throw new UserError('appNotFound');
    const next = [...apps];
    next[i] = { id: body.id, ...entry };
    saveApps(next);
    return apps[i];
  }
  const added = { id: makeId(entry.name, apps.map((a) => a.id)), ...entry };
  saveApps([...apps, added]);
  return apps.at(-1);
}

async function removeApp(id) {
  const app = apps.find((a) => a.id === id);
  if (!app) throw new UserError('appNotFound');
  await stopApp(app);
  saveApps(apps.filter((a) => a.id !== id));
  app.services.forEach((_, i) => {
    runtime.delete(key(app, i));
    rmSync(logFile(id, i), { force: true });
  });
}

/* ---------- http ---------- */

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (c) => {
      data += c;
      if (data.length > 64_000) { reject(new UserError('tooLarge')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new UserError('badJson')); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  // only this machine, by its own name (blocks DNS rebinding)
  if (req.headers.host !== `${HOST}:${PORT}` && req.headers.host !== `localhost:${PORT}`) return send(res, 403, { error: 'host' });
  const url = new URL(req.url, URL_SELF);
  const q = (k) => url.searchParams.get(k);
  const lang = pickLang(/** @type {string} */ (req.headers['x-lang']), req.headers['accept-language']);
  try {
    if (req.method === 'GET') {
      switch (url.pathname) {
        case '/': return send(res, 200, readFileSync(path.join(ROOT, 'index.html'), 'utf8'), 'text/html; charset=utf-8');
        case '/messages.mjs': return send(res, 200, readFileSync(path.join(ROOT, 'messages.mjs'), 'utf8'), 'text/javascript; charset=utf-8');
        case '/api/status': return send(res, 200, await status());
        case '/api/boot': return send(res, 200, { enabled: bootEnabled() });
        case '/api/folders': return send(res, 200, folderSuggestions());
        case '/api/settings': return send(res, 200, { projectsDir: settings.projectsDir ?? '', canPick: Boolean(await pickerKind()) });
        case '/api/scan': return send(res, 200, scan(q('dir')));
        case '/api/detect': return send(res, 200, detect(q('cwd')));
        case '/api/log': {
          const app = apps.find((a) => a.id === q('id'));
          if (!app) return send(res, 404, { error: t(lang, 'appNotFound') });
          const i = Math.min(Number(q('s')) || 0, app.services.length - 1);
          const file = logFile(app.id, i);
          const has = existsSync(file);
          const text = has ? tailLines(readFileSync(file, 'utf8'), 200) : '';
          const empty = t(lang, has ? 'logEmpty' : 'logNone');
          return send(res, 200, text || empty, 'text/plain; charset=utf-8');
        }
      }
    }
    if (req.method === 'POST') {
      // custom header = no cross-site form posts
      if (req.headers['x-launcher'] !== '1') return send(res, 403, { error: 'header' });
      const id = q('id');
      const pick = id ? apps.filter((a) => a.id === id) : apps;
      if (id && !pick.length) return send(res, 404, { error: t(lang, 'appNotFound') });
      switch (url.pathname) {
        case '/api/start': await Promise.all(pick.map((a) => startApp(a, lang))); return send(res, 200, { ok: true });
        case '/api/stop': await Promise.all(pick.map(stopApp)); return send(res, 200, { ok: true });
        case '/api/restart': {
          const targets = id ? pick : (await Promise.all(apps.map(async (a) => ((await isActive(a)) ? a : null)))).filter(Boolean);
          await Promise.all(targets.map((a) => restartApp(a, lang)));
          return send(res, 200, { ok: true, restarted: targets.map((a) => a.id) });
        }
        case '/api/boot':
          await setBoot(q('enabled') === '1', { script: path.join(ROOT, 'server.mjs'), vbs: path.join(ROOT, 'start.vbs') });
          return send(res, 200, { enabled: bootEnabled() });
        case '/api/pick-folder': return send(res, 200, { path: await pickFolder(q('start') || settings.projectsDir || '', t(lang, 'pickFolderTitle')) });
        case '/api/apps': return send(res, 200, saveApp(await readJson(req)));
        case '/api/apps/order': {
          const { ids } = await readJson(req);
          saveApps(reorderApps(apps, ids));
          return send(res, 200, { ok: true });
        }
        case '/api/apps/remove': await removeApp(id); return send(res, 200, { ok: true });
      }
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    if (e?.key) return send(res, 400, { error: t(lang, e.key, e.params) });
    send(res, 500, { error: String(e?.message ?? e) });
  }
});

server.once('error', (e) => {
  // already running: just show it
  if (e.code === 'EADDRINUSE') {
    if (!process.env.NO_BROWSER) openUrl(URL_SELF);
    setTimeout(() => process.exit(0), 500);
  } else throw e;
});

server.listen(PORT, HOST, async () => {
  console.log(`localdash on ${URL_SELF}
config: ${CONFIG}`);
  await Promise.all(apps.filter((a) => a.autostart).map(startApp));
  if (!process.env.NO_BROWSER) openUrl(URL_SELF);
});
