// @ts-check
/** Everything that differs between Windows, macOS and Linux about running and stopping apps. */
import { spawn, execFile } from 'node:child_process';

const IS_WIN = process.platform === 'win32';

/** @param {string} file @param {string[]} args @returns {Promise<{ out: string, missing: boolean }>} */
const run = (file, args) => new Promise((resolve) =>
  execFile(file, args, { windowsHide: true }, (e, out) =>
    // a non-zero exit with no output is normal (e.g. lsof finds nothing); only a missing binary matters
    resolve({ out: out ?? '', missing: /** @type {any} */ (e)?.code === 'ENOENT' })),
);

/** PIDs listening on TCP `port`, from `netstat -ano` (any Windows language). @param {string} text @param {number} port */
export function parseNetstat(text, port) {
  const pids = new Set();
  for (const line of text.split(/\r?\n/)) {
    const m = line.trim().match(/^TCP\s+(\S+):(\d+)\s+(\S+)\s+\S+\s+(\d+)$/);
    if (!m) continue;
    const [, , localPort, remote, pid] = m;
    // a listener has no remote end: 0.0.0.0:0 or [::]:0
    if (Number(localPort) === port && /:0$/.test(remote) && Number(pid) > 0) pids.add(Number(pid));
  }
  return pids;
}

/** PIDs from `lsof -t` (one per line; the port filter is done by lsof). @param {string} text */
export function parseLsof(text) {
  return new Set(text.split(/\s+/).filter(Boolean).map(Number).filter((n) => n > 0));
}

/** PIDs listening on `port`, from `ss -ltnpH` (Linux without lsof). @param {string} text @param {number} port */
export function parseSs(text, port) {
  const pids = new Set();
  for (const line of text.split('\n')) {
    const local = line.trim().split(/\s+/)[3] ?? '';
    if (Number(local.slice(local.lastIndexOf(':') + 1)) !== port) continue;
    for (const m of line.matchAll(/pid=(\d+)/g)) pids.add(Number(m[1]));
  }
  return pids;
}

/** @param {number} port @returns {Promise<Set<number>>} */
export async function pidsOnPort(port) {
  if (IS_WIN) return parseNetstat((await run('netstat', ['-ano', '-p', 'TCP'])).out, port);
  const lsof = await run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']);
  if (!lsof.missing) return parseLsof(lsof.out);
  return parseSs((await run('ss', ['-ltnpH'])).out, port);
}

/**
 * Starts `command` through the system shell. On macOS/Linux it leads its own process group,
 * so killTree can stop the shell and everything it started in one go.
 * @param {{ command: string, cwd: string, env: NodeJS.ProcessEnv, stdio: import('node:child_process').StdioOptions }} o
 */
export function spawnApp({ command, cwd, env, stdio }) {
  return spawn(command, { cwd, env, stdio, shell: true, windowsHide: true, detached: !IS_WIN });
}

const alive = (/** @type {number} */ pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/** Stops `pid` and its children: politely first, by force after 3 s. @param {number} pid */
export async function killTree(pid) {
  if (IS_WIN) {
    await run('taskkill', ['/PID', String(pid), '/T', '/F']);
    return;
  }
  /** @param {NodeJS.Signals} sig */
  const signal = (sig) => {
    try { process.kill(-pid, sig); } // the whole group, when pid leads one (apps we started)
    catch { try { process.kill(pid, sig); } catch { /* already gone */ } }
  };
  signal('SIGTERM');
  for (let i = 0; i < 30 && alive(pid); i++) await sleep(100);
  signal('SIGKILL');
}

/** Opens `url` in the default browser. @param {string} url */
export function openUrl(url) {
  const [file, args] = IS_WIN ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  execFile(file, args, { windowsHide: true }, () => {});
}
