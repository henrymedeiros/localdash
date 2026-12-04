import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectApp, parseEnv, formatEnv, makeId } from './lib.mjs';

test('detects a node app with a start script, its port and the no-browser flag (claude-board)', () => {
  const d = detectApp({
    folder: 'claude-board',
    files: {
      'package.json': JSON.stringify({ name: 'claude-board', scripts: { dev: 'vite', start: 'vite build && tsx server/index.ts' } }),
      'README.md': 'starts the server at http://127.0.0.1:4321 and opens it',
      // the dev-only vite port must not win over the real server port (vite.config is read first)
      'vite.config.ts': 'server: { port: 5173, proxy: { "/api": "http://127.0.0.1:4321" } }',
      'server/index.ts': "if (existsSync(webDir) && !process.env.NO_OPEN) {",
      'server/config.ts': 'port: Number(env.PORT ?? 4321),',
    },
  });
  assert.equal(d.name, 'Claude Board');
  assert.equal(d.command, 'npm start');
  assert.equal(d.port, 4321);
  assert.deepEqual(d.env, { NO_OPEN: '1' });
});

test('detects a python server (yt-downloader)', () => {
  const d = detectApp({
    folder: 'yt-downloader',
    files: {
      'server.py': 'PORT = int(os.environ.get("PORT", 8756))\nif os.environ.get("NO_BROWSER") != "1":',
      'README.md': 'The browser opens at <http://127.0.0.1:8756>.',
    },
  });
  assert.equal(d.command, 'python server.py');
  assert.equal(d.port, 8756);
  assert.deepEqual(d.env, { NO_BROWSER: '1' });
});

test('vite dev app without an explicit port falls back to 5173 and npm run dev', () => {
  const d = detectApp({
    folder: 'portfolio-v2',
    files: { 'package.json': JSON.stringify({ scripts: { dev: 'vite', build: 'vite build' }, devDependencies: { vite: '^8' } }) },
  });
  assert.equal(d.command, 'npm run dev');
  assert.equal(d.port, 5173);
});

test('next.js: "start" is the production server, so use dev on port 3000', () => {
  const d = detectApp({
    folder: 'portfolio-v2',
    files: { 'package.json': JSON.stringify({ scripts: { dev: 'next dev', build: 'next build', start: 'next start' }, dependencies: { next: '15' } }) },
  });
  assert.equal(d.command, 'npm run dev');
  assert.equal(d.port, 3000);
});

test('vite dev app with a configured port uses it', () => {
  const d = detectApp({
    folder: 'v',
    files: {
      'package.json': JSON.stringify({ scripts: { dev: 'vite' }, devDependencies: { vite: '^8' } }),
      'vite.config.ts': 'export default defineConfig({ server: { port: 5199 } })',
    },
  });
  assert.equal(d.port, 5199);
});

test('plain HTML folder is served statically on a free port, opening its page', () => {
  const d = detectApp({ folder: 'fnv-ultimate-planner', files: {}, htmlFiles: ['planner.html'], usedPorts: [8800] });
  assert.equal(d.port, 8801);
  assert.equal(d.command, 'python -m http.server 8801 --bind 127.0.0.1');
  assert.equal(d.path, '/planner.html');
  const withIndex = detectApp({ folder: 'x', files: {}, htmlFiles: ['about.html', 'index.html'] });
  assert.equal(withIndex.path, '/');
});

test('nothing recognizable leaves command and port empty', () => {
  const d = detectApp({ folder: 'misc', files: {} });
  assert.equal(d.command, '');
  assert.equal(d.port, null);
});

test('parseEnv / formatEnv round-trip KEY=VALUE lines', () => {
  assert.deepEqual(parseEnv('NO_OPEN=1\n\n # comentário\nA = b=c \n'), { NO_OPEN: '1', A: 'b=c' });
  assert.throws(() => parseEnv('sem igual'), { key: 'envLine', params: { line: 1 } });
  assert.equal(formatEnv({ A: '1', B: '2' }), 'A=1\nB=2');
});

test('makeId slugifies and avoids taken ids', () => {
  assert.equal(makeId('Meu App Ótimo!', []), 'meu-app-otimo');
  assert.equal(makeId('YT Downloader', ['yt-downloader']), 'yt-downloader-2');
  assert.equal(makeId('***', []), 'app');
});

/* ---------- v1 additions ---------- */
const pkg = (scripts, deps = {}) => ({ 'package.json': JSON.stringify({ scripts, dependencies: deps }) });

test('the lockfile picks the package manager', () => {
  const files = pkg({ dev: 'vite' });
  assert.equal(detectApp({ folder: 'a', files, entries: ['pnpm-lock.yaml'] }).command, 'pnpm dev');
  assert.equal(detectApp({ folder: 'a', files, entries: ['yarn.lock'] }).command, 'yarn dev');
  assert.equal(detectApp({ folder: 'a', files, entries: ['bun.lock'] }).command, 'bun run dev');
  assert.equal(detectApp({ folder: 'a', files: pkg({ start: 'node server.js' }), entries: ['bun.lockb'] }).command, 'bun start');
  assert.equal(detectApp({ folder: 'a', files, entries: ['package-lock.json'] }).command, 'npm run dev');
});

test('a --port / -p flag in the script wins over framework defaults', () => {
  assert.equal(detectApp({ folder: 'a', files: pkg({ dev: 'next dev -p 4000' }, { next: '15' }) }).port, 4000);
  assert.equal(detectApp({ folder: 'a', files: pkg({ dev: 'vite --port=5300' }) }).port, 5300);
  assert.equal(detectApp({ folder: 'a', files: pkg({ dev: 'astro dev --port 4400' }) }).port, 4400);
});

test('framework default ports: astro 4321, nuxt 3000, sveltekit (vite dev) 5173', () => {
  assert.equal(detectApp({ folder: 'a', files: pkg({ dev: 'astro dev' }, { astro: '5' }) }).port, 4321);
  assert.equal(detectApp({ folder: 'a', files: pkg({ dev: 'nuxt dev' }, { nuxt: '3' }) }).port, 3000);
  assert.equal(detectApp({ folder: 'a', files: pkg({ dev: 'vite dev' }, { '@sveltejs/kit': '2' }) }).port, 5173);
});

test('django: manage.py runs the dev server on 8000', () => {
  const d = detectApp({ folder: 'site', files: { 'manage.py': 'import django' }, entries: ['manage.py'] });
  assert.equal(d.command, 'python manage.py runserver 8000');
  assert.equal(d.port, 8000);
});

test('fastapi without uvicorn.run is started through uvicorn on 8000', () => {
  const d = detectApp({ folder: 'api', files: { 'main.py': 'from fastapi import FastAPI\napp = FastAPI()' } });
  assert.equal(d.command, 'uvicorn main:app --port 8000');
  assert.equal(d.port, 8000);
});

test('a python file that runs its own server keeps python <file> and its port= argument', () => {
  const d = detectApp({ folder: 'api', files: { 'main.py': 'app = FastAPI()\nuvicorn.run(app, host="127.0.0.1", port=8100)' } });
  assert.equal(d.command, 'python main.py');
  assert.equal(d.port, 8100);
});

test('Procfile web process, with $PORT filled in', () => {
  const d = detectApp({ folder: 'p', files: { Procfile: 'worker: node jobs.js\nweb: gunicorn app:app --bind 127.0.0.1:$PORT\n' } });
  assert.equal(d.command, 'gunicorn app:app --bind 127.0.0.1:5000');
  assert.equal(d.port, 5000);
});

/* ---------- projects with several services ---------- */
import { detectProject } from './lib.mjs';

test('detectProject: one runnable folder is one unnamed service', () => {
  const p = detectProject({ folder: 'blog', root: { files: pkg({ dev: 'astro dev' }) } });
  assert.deepEqual(p.services, [{ name: '', dir: '', command: 'npm run dev', port: 4321 }]);
  assert.equal(p.name, 'Blog');
});

test('detectProject: dev:web + dev:api scripts become two services', () => {
  const files = pkg({ dev: 'concurrently "npm:dev:*"', 'dev:web': 'vite', 'dev:api': 'tsx watch server.ts --port 3001' });
  const p = detectProject({ folder: 'shop', root: { files, entries: ['pnpm-lock.yaml'] } });
  assert.deepEqual(p.services, [
    { name: 'web', dir: '', command: 'pnpm dev:web', port: 5173 },
    { name: 'api', dir: '', command: 'pnpm dev:api', port: 3001 },
  ]);
});

test('detectProject: frontend/ and backend/ folders become two services', () => {
  const p = detectProject({
    folder: 'shop',
    root: { files: {}, entries: ['frontend', 'backend', 'README.md'] },
    subs: {
      frontend: { files: pkg({ dev: 'vite' }) },
      backend: { files: { 'main.py': 'from fastapi import FastAPI\napp = FastAPI()' } },
    },
  });
  assert.deepEqual(p.services, [
    { name: 'frontend', dir: 'frontend', command: 'npm run dev', port: 5173 },
    { name: 'backend', dir: 'backend', command: 'uvicorn main:app --port 8000', port: 8000 },
  ]);
});

test('detectProject: a lone runnable subfolder does not split the project', () => {
  const p = detectProject({
    folder: 'site',
    root: { files: pkg({ start: 'node server/index.js' }), entries: ['server'] },
    subs: { server: { files: {} } },
  });
  assert.deepEqual(p.services, [{ name: '', dir: '', command: 'npm start', port: null }]);
});
