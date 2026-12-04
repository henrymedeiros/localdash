import http from 'node:http';
import net from 'node:net';
import { spawn, exec, execFile } from 'node:child_process';
import { readFileSync, writeFileSync, renameSync, openSync, closeSync, mkdirSync, existsSync, rmSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { listeningPids, validateApps, tailLines, detectApp, parseEnv, formatEnv, makeId, reorderApps, PYTHON_ENTRIES } from './lib.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PROJECTS = path.dirname(ROOT); // the folder the launcher lives in, used for suggestions
const PORT = Number(process.env.LAUNCHER_PORT ?? 4300);
const HOST = '127.0.0.1';
const URL_SELF = `http://${HOST}:${PORT}/`;
const LOGS = path.join(ROOT, 'logs');
mkdirSync(LOGS, { recursive: true });

const APPS_FILE = process.env.LAUNCHER_APPS ?? path.join(ROOT, 'apps.json');
let apps = validateApps(JSON.parse(readFileSync(APPS_FILE, 'utf8')));
/** id -> { proc, exitCode, starting } */
const runtime = new Map();
const rt = (id) => {
  if (!runtime.has(id)) runtime.set(id, { proc: null, exitCode: null, starting: false });
  return runtime.get(id);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const openBrowser = (url) => exec(`start "" "${url}"`);
const logFile = (id) => path.join(LOGS, `${id}.log`);

class UserError extends Error {}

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

function netstat() {
  return new Promise((resolve) =>
    execFile('netstat', ['-ano', '-p', 'TCP'], { windowsHide: true }, (_e, out) => resolve(out ?? '')),
  );
}

function killTree(pid) {
  return new Promise((resolve) =>
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve()),
  );
}

async function startApp(app) {
  const r = rt(app.id);
  if (r.starting || (r.proc && r.proc.exitCode === null) || (await portOpen(app.port))) return;
  const fd = openSync(logFile(app.id), 'w');
  if (!existsSync(app.cwd)) {
    writeFileSync(fd, `Pasta não encontrada: ${app.cwd}\n`);
    closeSync(fd);
    r.exitCode = -1;
    return;
  }
  const proc = spawn(app.command, {
    cwd: app.cwd,
    // Python block-buffers stdout when it goes to a file, so prints would never show in the log
    env: { ...process.env, PYTHONUNBUFFERED: '1', ...app.env },
    shell: true,
    windowsHide: true,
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
  const r = rt(app.id);
  const proc = r.proc;
  r.proc = null;
  if (proc && proc.exitCode === null) await killTree(proc.pid);
  // also whatever is listening on the port (e.g. started outside the launcher)
  for (const pid of listeningPids(await netstat(), app.port)) await killTree(pid);
  for (let i = 0; i < 20 && (await portOpen(app.port)); i++) await sleep(250);
  Object.assign(r, { starting: false, exitCode: null });
}

async function restartApp(app) {
  await stopApp(app);
  await startApp(app);
}

/** Ligado, iniciando ou com falha: o que "Reiniciar tudo" deve tocar (apps desligados ficam desligados). */
async function isActive(app) {
  const r = rt(app.id);
  return r.starting || r.exitCode !== null || (r.proc && r.proc.exitCode === null) || (await portOpen(app.port));
}

async function status() {
  return Promise.all(
    apps.map(async (a) => {
      const r = rt(a.id);
      const up = await portOpen(a.port);
      if (up) r.starting = false;
      const state = up ? 'on' : r.starting ? 'starting' : r.exitCode !== null ? 'error' : 'off';
      return {
        ...a,
        envText: formatEnv(a.env),
        url: `http://${HOST}:${a.port}${a.path}`,
        state,
      };
    }),
  );
}

/* ---------- adding / editing apps ---------- */

const DETECT_FILES = [
  'package.json', 'README.md', 'readme.md', 'run.bat',
  'vite.config.ts', 'vite.config.js', 'vite.config.mjs',
  ...PYTHON_ENTRIES,
  'server.js', 'server.mjs', 'server.ts', 'index.js', 'index.mjs',
  'server/index.ts', 'server/index.js', 'server/config.ts', 'server/config.js', 'src/server.ts', 'src/server.js',
];

function detect(cwd) {
  if (!cwd || !existsSync(cwd) || !statSync(cwd).isDirectory()) throw new UserError('Pasta não encontrada.');
  const files = {};
  for (const rel of DETECT_FILES) {
    const p = path.join(cwd, rel);
    if (existsSync(p) && statSync(p).size < 300_000) files[rel] = readFileSync(p, 'utf8');
  }
  const htmlFiles = readdirSync(cwd).filter((f) => /\.html?$/i.test(f)).sort();
  return detectApp({ folder: path.basename(cwd), files, htmlFiles, usedPorts: apps.map((a) => a.port) });
}

function folderSuggestions() {
  try {
    return readdirSync(PROJECTS, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && path.join(PROJECTS, d.name) !== ROOT)
      .map((d) => path.join(PROJECTS, d.name))
      .filter((p) => !apps.some((a) => path.resolve(a.cwd) === path.resolve(p)));
  } catch {
    return [];
  }
}

/**
 * Native Windows folder dialog; resolves to the chosen path or null.
 * The launcher runs in the background, and Windows won't let a background process put a window in front of the
 * browser: so the dialog is owned by an invisible always-on-top form, and an Alt tap lifts the foreground lock.
 * One dialog at a time: a second click waits for the open one.
 */
let picking = null;
function pickFolder(start) {
  picking ??= runPicker(start).finally(() => { picking = null; });
  return picking;
}

function runPicker(start) {
  const ps = `$ProgressPreference = 'SilentlyContinue'
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -TypeDefinition '
      using System; using System.Text; using System.Runtime.InteropServices;
      public static class Front {
        delegate bool EnumProc(IntPtr h, IntPtr l);
        [DllImport("user32.dll")] static extern bool EnumThreadWindows(uint t, EnumProc cb, IntPtr l);
        [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
        [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint f);
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
        [DllImport("user32.dll")] static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
        // puts this thread''s dialog (class #32770) always on top and focused; true once done
        public static bool Raise() {
          IntPtr found = IntPtr.Zero;
          EnumThreadWindows(GetCurrentThreadId(), (h, l) => {
            var c = new StringBuilder(64); GetClassName(h, c, 64);
            if (c.ToString() == "#32770" && IsWindowVisible(h)) { found = h; return false; }
            return true;
          }, IntPtr.Zero);
          if (found == IntPtr.Zero) return false;
          SetWindowPos(found, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);
          keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero);
          SetForegroundWindow(found);
          return true;
        }
      }'
    $timer = New-Object System.Windows.Forms.Timer -Property @{ Interval = 50 }
    $timer.add_Tick({ if ([Front]::Raise()) { $timer.Stop() } })
    $timer.Start()
    $d = New-Object System.Windows.Forms.FolderBrowserDialog
    $d.Description = 'Escolha a pasta do app'
    $d.ShowNewFolderButton = $false
    if ($env:START -and (Test-Path $env:START)) { $d.SelectedPath = $env:START }
    if ($d.ShowDialog() -eq 'OK') { [Console]::Out.Write($d.SelectedPath) }`;
  return new Promise((resolve) =>
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encodePs(ps)], {
      windowsHide: true,
      encoding: 'utf8',
      env: { ...process.env, START: start || PROJECTS },
    }, (e, out, err) => {
      if (e || err?.trim()) console.error('seletor de pasta:', e?.message ?? '', err);
      resolve(out?.trim() || null);
    }),
  );
}

// -EncodedCommand: the script survives Windows command-line quoting untouched
const encodePs = (script) => Buffer.from(script, 'utf16le').toString('base64');

function saveApp(body) {
  const port = Number(body.port);
  let env;
  try { env = parseEnv(String(body.envText ?? '')); } catch (e) { throw new UserError(e.message); }
  const entry = {
    name: String(body.name ?? '').trim(),
    description: String(body.description ?? '').trim(),
    cwd: String(body.cwd ?? '').trim(),
    command: String(body.command ?? '').trim(),
    port,
    path: '/' + String(body.path ?? '').trim().replace(/^\/+/, ''),
    autostart: body.autostart !== false,
    env,
  };
  if (!entry.name) throw new UserError('Dê um nome ao app.');
  if (!entry.cwd || !existsSync(entry.cwd)) throw new UserError('Pasta não encontrada.');
  if (!entry.command) throw new UserError('Informe o comando que liga o app.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UserError('Porta inválida.');
  if (port === PORT) throw new UserError(`A porta ${PORT} é a do próprio painel.`);
  const other = apps.find((a) => a.port === port && a.id !== body.id);
  if (other) throw new UserError(`A porta ${port} já é do app "${other.name}".`);

  if (body.id) {
    const i = apps.findIndex((a) => a.id === body.id);
    if (i < 0) throw new UserError('App não encontrado.');
    const next = [...apps];
    next[i] = { id: body.id, ...entry };
    saveApps(next);
    return next[i];
  }
  const added = { id: makeId(entry.name, apps.map((a) => a.id)), ...entry };
  saveApps([...apps, added]);
  return added;
}

async function removeApp(id) {
  const app = apps.find((a) => a.id === id);
  if (!app) throw new UserError('App não encontrado.');
  await stopApp(app);
  saveApps(apps.filter((a) => a.id !== id));
  runtime.delete(id);
  rmSync(logFile(id), { force: true });
}

/* ---------- start with Windows ---------- */

// a shortcut in the user's Startup folder that runs start.vbs /silent
const STARTUP_LNK = path.join(process.env.APPDATA ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Apps locais.lnk');
const bootEnabled = () => existsSync(STARTUP_LNK);

function setBoot(enabled) {
  if (!enabled) {
    rmSync(STARTUP_LNK, { force: true });
    return Promise.resolve();
  }
  // paths go in env vars, never spliced into the script
  const ps = `$l = (New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK);
    $l.TargetPath = "$env:WINDIR\\System32\\wscript.exe";
    $l.Arguments = '"' + $env:VBS + '" /silent';
    $l.WorkingDirectory = $env:DIR;
    $l.Description = 'Liga os apps locais com o Windows';
    $l.Save()`;
  return new Promise((resolve, reject) =>
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePs(ps)], {
      windowsHide: true,
      env: { ...process.env, LNK: STARTUP_LNK, VBS: path.join(ROOT, 'start.vbs'), DIR: ROOT },
    }, (e) => (e || !bootEnabled() ? reject(e ?? new Error('atalho não foi criado')) : resolve())),
  );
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
      if (data.length > 64_000) { reject(new UserError('Pedido grande demais.')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new UserError('JSON inválido.')); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  // only this machine, by its own name (blocks DNS rebinding)
  if (req.headers.host !== `${HOST}:${PORT}` && req.headers.host !== `localhost:${PORT}`) return send(res, 403, { error: 'host' });
  const url = new URL(req.url, URL_SELF);
  const q = (k) => url.searchParams.get(k);
  try {
    if (req.method === 'GET') {
      switch (url.pathname) {
        case '/': return send(res, 200, readFileSync(path.join(ROOT, 'index.html'), 'utf8'), 'text/html; charset=utf-8');
        case '/api/status': return send(res, 200, await status());
        case '/api/boot': return send(res, 200, { enabled: bootEnabled() });
        case '/api/folders': return send(res, 200, folderSuggestions());
        case '/api/detect': return send(res, 200, detect(q('cwd')));
        case '/api/log': {
          const app = apps.find((a) => a.id === q('id'));
          if (!app) return send(res, 404, { error: 'App não encontrado.' });
          const has = existsSync(logFile(app.id));
          const text = has ? tailLines(readFileSync(logFile(app.id), 'utf8'), 200) : '';
          const empty = has ? '(o app ainda não escreveu nada no log)' : '(sem log: o app não foi iniciado por aqui)';
          return send(res, 200, text || empty, 'text/plain; charset=utf-8');
        }
      }
    }
    if (req.method === 'POST') {
      // custom header = no cross-site form posts
      if (req.headers['x-launcher'] !== '1') return send(res, 403, { error: 'header' });
      const id = q('id');
      const pick = id ? apps.filter((a) => a.id === id) : apps;
      if (id && !pick.length) return send(res, 404, { error: 'App não encontrado.' });
      switch (url.pathname) {
        case '/api/start': await Promise.all(pick.map(startApp)); return send(res, 200, { ok: true });
        case '/api/stop': await Promise.all(pick.map(stopApp)); return send(res, 200, { ok: true });
        case '/api/restart': {
          const targets = id ? pick : (await Promise.all(apps.map(async (a) => ((await isActive(a)) ? a : null)))).filter(Boolean);
          await Promise.all(targets.map(restartApp));
          return send(res, 200, { ok: true, restarted: targets.map((a) => a.id) });
        }
        case '/api/boot': await setBoot(q('enabled') === '1'); return send(res, 200, { enabled: bootEnabled() });
        case '/api/pick-folder': return send(res, 200, { path: await pickFolder(q('start')) });
        case '/api/apps': return send(res, 200, saveApp(await readJson(req)));
        case '/api/apps/order': {
          const { ids } = await readJson(req);
          let next;
          try { next = reorderApps(apps, ids); } catch (e) { throw new UserError(e.message); }
          saveApps(next);
          return send(res, 200, { ok: true });
        }
        case '/api/apps/remove': await removeApp(id); return send(res, 200, { ok: true });
      }
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    if (e instanceof UserError) return send(res, 400, { error: e.message });
    send(res, 500, { error: String(e?.message ?? e) });
  }
});

server.once('error', (e) => {
  // already running: just show it
  if (e.code === 'EADDRINUSE') {
    if (!process.env.NO_BROWSER) openBrowser(URL_SELF);
    setTimeout(() => process.exit(0), 500);
  } else throw e;
});

server.listen(PORT, HOST, async () => {
  console.log(`Launcher em ${URL_SELF}`);
  await Promise.all(apps.filter((a) => a.autostart).map(startApp));
  if (!process.env.NO_BROWSER) openBrowser(URL_SELF);
});
