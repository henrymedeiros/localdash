// @ts-check
/** Where localdash keeps its files: the user's config folder, not the install folder (npm may replace that). */
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { validateApps } from './lib.mjs';

/**
 * %APPDATA%\localdash, ~/Library/Application Support/localdash or $XDG_CONFIG_HOME/localdash.
 * LOCALDASH_HOME overrides it (tests, portable setups).
 * @param {{ platform?: string, env?: Record<string, string | undefined>, home?: string }} [o]
 */
export function configDir({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (env.LOCALDASH_HOME) return env.LOCALDASH_HOME;
  if (platform === 'win32') return path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'localdash');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'localdash');
  return path.join(env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'localdash');
}

/** Small preferences ({ projectsDir }); a broken or missing file means defaults. @param {string} file */
export function loadSettings(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; }
}

/** @param {string} file @param {Record<string, unknown>} settings */
export function saveSettings(file, settings) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(settings, null, 2) + '\n');
}

/**
 * The saved apps. The first run copies `legacy` (the apps.json of the Windows-only version) if it exists.
 * @param {string} file @param {string} legacy
 */
export function loadApps(file, legacy) {
  if (!existsSync(file)) {
    mkdirSync(path.dirname(file), { recursive: true });
    if (existsSync(legacy)) copyFileSync(legacy, file);
    else writeFileSync(file, '[]\n');
  }
  return validateApps(JSON.parse(readFileSync(file, 'utf8')));
}
