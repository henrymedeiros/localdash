#!/usr/bin/env node
// @ts-check
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const has = (/** @type {string[]} */ ...names) => names.some((n) => args.includes(n));

if (has('--help', '-h')) {
  console.log(`Usage: localdash [--port <n>] [--no-open]

Starts the localdash panel (http://127.0.0.1:4300) and the apps marked to start with it.
If the panel is already running, just opens it.

Options:
  --port <n>   panel port (also LOCALDASH_PORT)
  --no-open    do not open the browser (also NO_BROWSER=1)
  --version    print the version

Config and logs live in LOCALDASH_HOME, or by default:
  Windows  %APPDATA%\\localdash
  macOS    ~/Library/Application Support/localdash
  Linux    ~/.config/localdash`);
  process.exit(0);
}

if (has('--version', '-v')) {
  console.log(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version);
  process.exit(0);
}

const at = args.indexOf('--port');
if (at >= 0) {
  const port = Number(args[at + 1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('localdash: --port needs a number between 1 and 65535');
    process.exit(1);
  }
  process.env.LOCALDASH_PORT = String(port);
}
if (has('--no-open')) process.env.NO_BROWSER = '1';

await import('./server.mjs');
