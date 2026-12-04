// @ts-check
/** Desktop integration that differs per OS: the native folder dialog and starting at login. */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/** @typedef {{ platform?: string, env?: Record<string, string | undefined>, home?: string }} Where */

/** @param {Where} [o] */
const where = ({ platform = process.platform, env = process.env, home = homedir() } = {}) => ({ platform, env, home });

/* ---------- start at login ---------- */

/** The file whose existence means "start at login". @param {Where} [o] */
export function bootFile(o) {
  const { platform, env, home } = where(o);
  if (platform === 'win32') {
    return path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'localdash.lnk');
  }
  if (platform === 'darwin') return path.join(home, 'Library', 'LaunchAgents', 'dev.localdash.plist');
  return path.join(env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'autostart', 'localdash.desktop');
}

/** The shortcut made by the Windows-only version. @param {Where} [o] */
const legacyLnk = (o) => path.join(path.dirname(bootFile(o)), 'Apps locais.lnk');

const xml = (/** @type {string} */ s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A macOS LaunchAgent that runs the server at login, without opening the browser. @param {string} node @param {string} script */
export function launchAgentPlist(node, script) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>dev.localdash</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(node)}</string>
    <string>${xml(script)}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>NO_BROWSER</key>
    <string>1</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
`;
}

/** Quotes one Exec argument as the desktop entry spec asks. @param {string} s */
const execArg = (s) => `"${s.replace(/(["`$\\])/g, '\\$1')}"`;

/** An XDG autostart entry (GNOME, KDE, XFCE…). @param {string} node @param {string} script */
export function desktopEntry(node, script) {
  return `[Desktop Entry]
Type=Application
Name=localdash
Comment=Start your local apps at login
Exec=env NO_BROWSER=1 ${execArg(node)} ${execArg(script)}
Terminal=false
X-GNOME-Autostart-enabled=true
`;
}

/** @param {Where} [o] */
export function bootEnabled(o) {
  return existsSync(bootFile(o)) || (where(o).platform === 'win32' && existsSync(legacyLnk(o)));
}

// -EncodedCommand: the script survives Windows command-line quoting untouched
const encodePs = (/** @type {string} */ script) => Buffer.from(script, 'utf16le').toString('base64');

/**
 * @param {boolean} enabled
 * @param {Where & { node?: string, script?: string, vbs?: string }} [o] script: server.mjs; vbs: start.vbs (Windows)
 */
export async function setBoot(enabled, o = {}) {
  const { platform } = where(o);
  const file = bootFile(o);
  if (!enabled) {
    rmSync(file, { force: true });
    if (platform === 'win32') rmSync(legacyLnk(o), { force: true });
    return;
  }
  const node = o.node ?? process.execPath;
  const script = o.script ?? '';
  mkdirSync(path.dirname(file), { recursive: true });
  if (platform === 'darwin') return writeFileSync(file, launchAgentPlist(node, script));
  if (platform !== 'win32') return writeFileSync(file, desktopEntry(node, script));
  // Windows: a shortcut that runs start.vbs /silent (no console window). Paths go in env vars, never into the script.
  const ps = `$l = (New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK);
    $l.TargetPath = "$env:WINDIR\\System32\\wscript.exe";
    $l.Arguments = '"' + $env:VBS + '" /silent';
    $l.WorkingDirectory = $env:DIR;
    $l.Description = 'localdash: start local apps at login';
    $l.Save()`;
  const vbs = o.vbs ?? '';
  await new Promise((resolve, reject) =>
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePs(ps)], {
      windowsHide: true,
      env: { ...process.env, LNK: file, VBS: vbs, DIR: path.dirname(vbs) },
    }, (e) => (e || !existsSync(file) ? reject(e ?? new Error('shortcut was not created')) : resolve(undefined))),
  );
  rmSync(legacyLnk(o), { force: true });
}

/* ---------- folder dialog ---------- */

const OSASCRIPT = [
  'on run argv',
  '  activate',
  '  try',
  '    if item 2 of argv is not "" then',
  '      return POSIX path of (choose folder with prompt (item 1 of argv) default location (POSIX file (item 2 of argv)))',
  '    end if',
  '    return POSIX path of (choose folder with prompt (item 1 of argv))',
  '  on error',
  '    return ""',
  '  end try',
  'end run',
];

/**
 * [file, args] for a folder dialog on macOS or Linux. Paths and titles go as arguments, never into a script.
 * @param {'osascript' | 'zenity' | 'kdialog'} kind @param {string} start @param {string} title
 * @returns {[string, string[]]}
 */
export function pickerCommand(kind, start, title) {
  if (kind === 'osascript') return ['osascript', [...OSASCRIPT.flatMap((l) => ['-e', l]), title, start]];
  if (kind === 'zenity') return ['zenity', ['--file-selection', '--directory', `--title=${title}`, ...(start ? [`--filename=${start.replace(/\/?$/, '/')}`] : [])]];
  return ['kdialog', ['--getexistingdirectory', start || '.', '--title', title]];
}

/** @type {Promise<string | null> | null} */
let kindCache = null;

/** Which folder dialog this machine has, or null (the page then hides "Choose…"). */
export function pickerKind() {
  kindCache ??= (async () => {
    if (process.platform === 'win32') return 'powershell';
    if (process.platform === 'darwin') return 'osascript';
    for (const bin of ['zenity', 'kdialog']) {
      const found = await new Promise((resolve) => execFile('sh', ['-c', `command -v ${bin}`], (e) => resolve(!e)));
      if (found) return bin;
    }
    return null;
  })();
  return kindCache;
}

/** @type {Promise<string | null> | null} */
let picking = null;

/** Opens the native folder dialog; resolves to the chosen path or null. One dialog at a time. @param {string} start @param {string} title */
export function pickFolder(start, title) {
  picking ??= runPicker(start, title).finally(() => { picking = null; });
  return picking;
}

/** @param {string} start @param {string} title @returns {Promise<string | null>} */
async function runPicker(start, title) {
  const kind = await pickerKind();
  if (!kind) return null;
  if (kind === 'powershell') return windowsPicker(start, title);
  const [file, args] = pickerCommand(/** @type {any} */ (kind), start, title);
  return new Promise((resolve) => execFile(file, args, { encoding: 'utf8' }, (_e, out) => {
    const p = (out ?? '').trim();
    resolve(p ? p.replace(/(.)\/$/, '$1') : null); // cancel = empty output
  }));
}

/**
 * Native Windows folder dialog.
 * The server runs in the background, and Windows won't let a background process put a window in front of the
 * browser: so the dialog is owned by an invisible always-on-top form, and an Alt tap lifts the foreground lock.
 * @param {string} start @param {string} title @returns {Promise<string | null>}
 */
function windowsPicker(start, title) {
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
    $d.Description = $env:TITLE
    $d.ShowNewFolderButton = $false
    if ($env:START -and (Test-Path $env:START)) { $d.SelectedPath = $env:START }
    if ($d.ShowDialog() -eq 'OK') { [Console]::Out.Write($d.SelectedPath) }`;
  return new Promise((resolve) =>
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encodePs(ps)], {
      windowsHide: true,
      encoding: 'utf8',
      env: { ...process.env, START: start, TITLE: title },
    }, (e, out, err) => {
      if (e || err?.trim()) console.error('folder picker:', e?.message ?? '', err);
      resolve(out?.trim() || null);
    }),
  );
}
