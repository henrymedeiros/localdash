/** An error meant for the user: `key` is a text in messages.mjs, translated when it is sent. */
export const userError = (key, params = {}) => Object.assign(new Error(key), { key, params });

export function validateApps(apps) {
  if (!Array.isArray(apps)) throw new Error('apps.json must be a list');
  const seen = new Set();
  return apps.map((a, i) => {
    const where = `apps.json[${i}]`;
    if (typeof a.id !== 'string' || !/^[\w-]+$/.test(a.id)) throw new Error(`${where}: invalid id`);
    if (seen.has(a.id)) throw new Error(`${where}: duplicate id "${a.id}"`);
    seen.add(a.id);
    for (const k of ['name', 'cwd'])
      if (typeof a[k] !== 'string' || !a[k]) throw new Error(`${where}: ${k} is required`);
    // the single-command format (command + port) is one service
    const { command, port, services: raw = [{ name: '', command, port }], ...rest } = a;
    if (!Array.isArray(raw) || !raw.length) throw new Error(`${where}: needs at least one service`);
    const services = raw.map((s, j) => {
      if (!validPort(s.port)) throw new Error(`${where}.services[${j}]: invalid port`);
      return { name: String(s.name ?? ''), command: String(s.command ?? ''), port: s.port, dir: String(s.dir ?? '') };
    });
    if (!services.some((s) => s.command)) throw new Error(`${where}: no service has a command`);
    return {
      description: '',
      path: '/',
      autostart: true,
      ...rest,
      env: { ...(a.env ?? {}) },
      services,
    };
  });
}

const validPort = (p) => Number.isInteger(p) && p >= 1 && p <= 65535;

/** One state for an app from its services' states. */
export function appState(states) {
  if (states.every((s) => s === 'on')) return 'on';
  if (states.includes('starting')) return 'starting';
  if (states.includes('on')) return 'partial';
  if (states.includes('error')) return 'error';
  return 'off';
}

export const PYTHON_ENTRIES = ['server.py', 'app.py', 'main.py'];
const STATIC_BASE_PORT = 8800;

const prettyName = (folder) =>
  folder.split(/[-_\s]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

const isViteConfig = (rel) => /^vite\.config\./.test(rel);

function serverPort(files) {
  const code = Object.entries(files).filter(([rel]) => !isViteConfig(rel)).map(([, t]) => t).join('\n');
  // a default in code: PORT", 8756)  |  PORT ?? 4321  |  PORT || 3000  |  PORT = 3000
  const def = code.match(/\bPORT\b["']?\s*(?:,|\?\?|\|\||=)\s*(?:int\(\s*)?(\d{4,5})\b/);
  if (def) return Number(def[1]);
  // a keyword argument: app.run(port=5001), uvicorn.run(app, port=8100)
  const kw = code.match(/\bport\s*=\s*(\d{4,5})\b/);
  if (kw) return Number(kw[1]);
  const url = code.match(/(?:localhost|127\.0\.0\.1):(\d{4,5})\b/);
  return url ? Number(url[1]) : null;
}

function vitePort(files) {
  const cfg = Object.entries(files).filter(([rel]) => isViteConfig(rel)).map(([, t]) => t).join('\n');
  const m = cfg.match(/\bport\s*:\s*(\d{4,5})\b/);
  return m ? Number(m[1]) : 5173;
}

// "start" scripts that serve a production build (need a build first): prefer "dev" over them
const PROD_START = /\b(next|nuxt|remix-serve)\s+start\b|\b(vite|astro)\s+preview\b|^serve\b/;

const LOCKFILES = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lockb', 'bun'], ['bun.lock', 'bun']];

/** How `pm` runs the package.json script `name`. */
function runScript(pm, name) {
  if (name === 'start') return `${pm} start`;
  return pm === 'npm' || pm === 'bun' ? `${pm} run ${name}` : `${pm} ${name}`;
}

const flagPort = (cmd) => {
  const m = cmd.match(/(?:--port|-p)[ =](\d{2,5})\b/);
  return m ? Number(m[1]) : null;
};

/** The port a dev-server script listens on by default, or null when it is not a known one. */
function frameworkPort(script, files) {
  if (/^vite(?:\s+(?:dev|serve))?(?:\s+-|\s*$)/.test(script)) return vitePort(files); // vite, vite dev, sveltekit
  if (/^astro\s+dev\b/.test(script)) return 4321;
  if (/^(?:next|nuxt|nuxi)\s+dev\b/.test(script)) return 3000;
  return null;
}

/**
 * Best guess of how to run a project folder.
 * input: { folder, files: {relPath: text}, entries?: top-level names, htmlFiles?: string[], usedPorts?: number[] }
 */
export function detectApp({ folder, files, entries = [], htmlFiles = [], usedPorts = [] }) {
  const out = { name: prettyName(folder), command: '', port: null, path: '/', env: {} };
  const all = Object.values(files).join('\n');
  let pkg = null;
  try { pkg = files['package.json'] ? JSON.parse(files['package.json']) : null; } catch { /* broken package.json */ }
  const deps = pkg ? { ...pkg.dependencies, ...pkg.devDependencies } : {};
  const pm = LOCKFILES.find(([f]) => entries.includes(f))?.[1] ?? 'npm';
  const scripts = pkg?.scripts ?? {};
  const useDev = scripts.dev && (!scripts.start || PROD_START.test(scripts.start));
  const script = useDev ? scripts.dev : scripts.start;
  const web = files.Procfile?.match(/^web:\s*(.+?)\s*$/m)?.[1];
  const py = PYTHON_ENTRIES.find((f) => f in files);

  if (script) {
    out.command = runScript(pm, useDev ? 'dev' : 'start');
    out.port = flagPort(script) ?? frameworkPort(script, files) ?? serverPort(files)
      ?? (deps.next || deps.nuxt ? 3000 : null);
  } else if (web) {
    const port = /\$\{?PORT\}?/.test(web) ? 5000 : flagPort(web) ?? Number(web.match(/:(\d{4,5})\b/)?.[1] ?? 5000);
    out.command = web.replace(/\$\{?PORT\}?/g, String(port));
    out.port = port;
  } else if ('manage.py' in files || entries.includes('manage.py')) {
    out.command = 'python manage.py runserver 8000';
    out.port = 8000;
  } else if (py) {
    const code = files[py];
    const fastapi = code.match(/(\w+)\s*=\s*FastAPI\(/);
    if (fastapi && !/\buvicorn\.run\(/.test(code)) {
      out.command = `uvicorn ${py.replace(/\.py$/, '')}:${fastapi[1]} --port 8000`;
      out.port = 8000;
    } else {
      out.command = `python ${py}`;
      out.port = serverPort(files) ?? (/\bflask\b/i.test(all) ? 5000 : null);
    }
  } else if (htmlFiles.length) {
    let port = STATIC_BASE_PORT;
    while (usedPorts.includes(port)) port++;
    out.port = port;
    out.command = `python -m http.server ${port} --bind 127.0.0.1`;
    out.path = htmlFiles.includes('index.html') ? '/' : `/${htmlFiles[0]}`;
  }

  for (const flag of ['NO_BROWSER', 'NO_OPEN']) if (all.includes(flag)) out.env[flag] = '1';
  if (deps['react-scripts']) out.env.BROWSER = 'none';
  return out;
}

const samePath = (a, b) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();

/**
 * Turns detected projects into a checklist: drops the ones already on the panel, and pre-selects only those
 * that can run without clashing on a port with an app or with an earlier pick.
 */
export function planScan(found, apps) {
  const taken = new Map(apps.flatMap((a) => a.services.map((s) => [s.port, a.name])));
  const plan = [];
  for (const f of found) {
    if (apps.some((a) => samePath(a.cwd, f.cwd))) continue;
    const ports = f.services.map((s) => s.port);
    const runnable = f.services.length > 0 && f.services.every((s) => s.port) && f.services.some((s) => s.command);
    const clashPort = runnable ? ports.find((p) => taken.has(p)) : undefined;
    const clash = clashPort === undefined ? undefined : taken.get(clashPort);
    plan.push({ ...f, selected: runnable && !clash, ...(clash ? { clash, clashPort } : {}) });
    if (runnable && !clash) for (const p of ports) taken.set(p, f.name);
  }
  return plan;
}

// folder pairs that usually hold the two halves of one app
const PART_DIRS = ['frontend', 'backend', 'client', 'server', 'web', 'api', 'front', 'back', 'ui'];

/**
 * How to run a project, as services: a dev:web/dev:api script pair, a frontend/backend folder pair,
 * or else the folder itself as one unnamed service.
 * input: { folder, root: detectApp input without folder, subs?: { [dir]: same, for PART_DIRS present } }
 */
export function detectProject({ folder, root, subs = {}, usedPorts = [] }) {
  const single = detectApp({ folder, usedPorts, ...root });
  const out = { name: single.name, path: single.path, env: { ...single.env }, services: [] };

  let pkg = null;
  try { pkg = root.files?.['package.json'] ? JSON.parse(root.files['package.json']) : null; } catch { /* broken */ }
  const scripts = pkg?.scripts ?? {};
  const pm = LOCKFILES.find(([f]) => (root.entries ?? []).includes(f))?.[1] ?? 'npm';
  for (const prefix of ['dev', 'start']) {
    const pairs = Object.keys(scripts).filter((k) => k.startsWith(prefix + ':') && /^[\w-]+$/.test(k.slice(prefix.length + 1)));
    if (pairs.length < 2) continue;
    out.services = pairs.map((k) => ({
      name: k.slice(prefix.length + 1),
      dir: '',
      command: runScript(pm, k),
      port: flagPort(scripts[k]) ?? frameworkPort(scripts[k], root.files ?? {}),
    }));
    return out;
  }

  const parts = PART_DIRS.filter((d) => subs[d])
    .map((d) => ({ d, found: detectApp({ folder: d, ...subs[d] }) }))
    .filter(({ found }) => found.command);
  if (parts.length >= 2) {
    out.services = parts.map(({ d, found }) => ({ name: d, dir: d, command: found.command, port: found.port }));
    for (const { found } of parts) Object.assign(out.env, found.env);
    return out;
  }

  out.services = [{ name: '', dir: '', command: single.command, port: single.port }];
  return out;
}

export { PART_DIRS };

export function parseEnv(text) {
  const env = {};
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const eq = line.indexOf('=');
    if (eq < 1) throw userError('envLine', { line: i + 1 });
    env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  });
  return env;
}

export const formatEnv = (env) => Object.entries(env ?? {}).map(([k, v]) => `${k}=${v}`).join('\n');

export function makeId(name, taken) {
  const base = name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'app';
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

export function tailLines(text, n) {
  const lines = text.replace(/\s+$/, '').split(/\r?\n/);
  return lines.slice(-n).join('\n');
}

/** The apps in the order of `ids`, which must list every app exactly once (a stale page must not drop apps). */
export function reorderApps(apps, ids) {
  const byId = new Map(apps.map((a) => [a.id, a]));
  if (!Array.isArray(ids) || ids.length !== apps.length || new Set(ids).size !== ids.length || !ids.every((id) => byId.has(id)))
    throw userError('orderMismatch');
  return ids.map((id) => byId.get(id));
}
