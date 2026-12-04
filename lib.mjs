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
    for (const k of ['name', 'cwd', 'command'])
      if (typeof a[k] !== 'string' || !a[k]) throw new Error(`${where}: ${k} is required`);
    if (!Number.isInteger(a.port) || a.port < 1 || a.port > 65535) throw new Error(`${where}: invalid port`);
    return {
      description: '',
      path: '/',
      autostart: true,
      ...a,
      env: { ...(a.env ?? {}) },
    };
  });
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

/**
 * Best guess of how to run a project folder.
 * input: { folder, files: {relPath: text}, htmlFiles?: string[], usedPorts?: number[] }
 */
export function detectApp({ folder, files, htmlFiles = [], usedPorts = [] }) {
  const out = { name: prettyName(folder), command: '', port: null, path: '/', env: {} };
  const all = Object.values(files).join('\n');
  let pkg = null;
  try { pkg = files['package.json'] ? JSON.parse(files['package.json']) : null; } catch { /* broken package.json */ }
  const deps = pkg ? { ...pkg.dependencies, ...pkg.devDependencies } : {};
  const py = PYTHON_ENTRIES.find((f) => f in files);

  const scripts = pkg?.scripts ?? {};
  const useDev = scripts.dev && (!scripts.start || PROD_START.test(scripts.start));
  if (useDev) out.command = 'npm run dev';
  else if (scripts.start) out.command = 'npm start';
  else if (py) out.command = `python ${py}`;

  if (useDev && /^vite\b/.test(scripts.dev)) out.port = vitePort(files);
  else if (out.command) {
    out.port = serverPort(files);
    if (!out.port && deps.next) out.port = 3000;
    if (!out.port && /\bflask\b/i.test(all)) out.port = 5000;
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
