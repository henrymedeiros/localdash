# localdash

**Point it at your projects folder. That's the setup.**

localdash is a small local dashboard for the dev servers on your machine. It looks inside each project, works
out how to start it (command, port, environment), and gives you one page to start, stop, restart, read the logs
and open every app. No config file to write, no terminal tabs to babysit.

![Scanning a projects folder, adding the apps and starting them all](media/demo.gif)

```sh
npx localdash
```

Zero dependencies. Windows, macOS and Linux. English and Portuguese.

## What it does

- **Finds your apps.** Scan a folder and every project in it shows up as a checklist, already filled in.
  Port clashes and projects it can't figure out are flagged instead of guessed.
- **Runs them.** Start, stop or restart one app or all of them. Stopping kills the whole process tree (the
  shell, `npm`, and the server it started), so nothing is left holding the port.
- **Handles front end + back end.** An app can have several services, each with its own command, port and
  subfolder. One click starts them all; each gets its own status dot and log tab, and a card turns amber when
  only part of the app is up.
- **Shows what's up.** A green dot means something answers on the app's port, an **Open** button takes you
  there, and **Log** shows the last 200 lines of its output.
- **Starts with your computer** (optional): a Startup shortcut on Windows, a LaunchAgent on macOS, an XDG
  autostart entry on Linux. The panel comes up in the background with the apps you marked.
- **Stays out of the way.** Drag to reorder (or use ↑/↓ on the handle), edit any detected value, and it only
  listens on `127.0.0.1`.

## What it detects

| Project | Command | Port |
| --- | --- | --- |
| `package.json` with `dev` / `start` | `npm`, `pnpm`, `yarn` or `bun`, picked from the lockfile | `--port` / `-p` in the script, then the framework default |
| Vite, SvelteKit | `… run dev` | `vite.config` `server.port`, else 5173 |
| Next.js, Nuxt | `… run dev` (their `start` needs a build) | 3000 |
| Astro | `… run dev` | 4321 |
| Node server (`server.js`, `src/server.ts`…) | `… start` | `PORT ?? 4000`-style defaults in the code |
| Django (`manage.py`) | `python manage.py runserver 8000` | 8000 |
| FastAPI | `uvicorn main:app --port 8000` (or `python main.py` if it calls `uvicorn.run`) | 8000 or `port=` |
| Flask / plain Python (`server.py`, `app.py`, `main.py`) | `python <file>` | `PORT` default or `port=`, Flask 5000 |
| `Procfile` | the `web:` line, with `$PORT` filled in | 5000 |
| `dev:web` + `dev:api` (any `dev:*` / `start:*` pair) | one service per script | per script, as above |
| `frontend/` + `backend/` (also `client/` `server/`, `web/` `api/`…) | one service per folder, detected like any project | per folder |
| Folder of `.html` files | `python -m http.server` | a free port from 8800 |

It also notices `NO_BROWSER` / `NO_OPEN` flags in the code and sets them, so apps don't pop open a tab on every
start. Everything detected can be edited before saving.

## Why not PM2, mprocs or Overmind?

They're great, and they solve a different problem.

| | localdash | PM2 | mprocs | Overmind / Foreman |
| --- | --- | --- | --- | --- |
| Setup | scan a folder | a command or an ecosystem file per app | a `mprocs.yaml` | a `Procfile` per project |
| Interface | web page | CLI (web dashboard is the paid PM2 Plus) | terminal UI | terminal |
| Works out commands and ports | yes | no | no | no |
| Many unrelated projects in one place | yes | yes | yes | one project at a time |
| Built for | your dev machine | production Node servers | running several commands side by side | one app's processes |

If you live in the terminal and like config files, mprocs is lovely. localdash is for the folder full of side
projects you start a few times a week and never remember which port or which command.

## Usage

```sh
npx localdash              # start the panel (http://127.0.0.1:4300) and open it
npm i -g localdash         # or install it and run `localdash`
localdash --port 4400      # another port (also LOCALDASH_PORT)
localdash --no-open        # don't open the browser (also NO_BROWSER=1)
```

Running it again while it's up just opens the page. On Windows, `start.vbs` starts it without a console window.

Config and logs live in your user folder, so updates never touch them:

| OS | Folder |
| --- | --- |
| Windows | `%APPDATA%\localdash` |
| macOS | `~/Library/Application Support/localdash` |
| Linux | `$XDG_CONFIG_HOME/localdash` (`~/.config/localdash`) |

`LOCALDASH_HOME` moves it anywhere. `apps.json` is plain JSON if you'd rather edit by hand:

```json
[
  {
    "id": "shop", "name": "Shop", "cwd": "/home/me/projects/shop", "path": "/", "autostart": true,
    "env": { "BROWSER": "none" },
    "services": [
      { "name": "web", "dir": "frontend", "command": "pnpm dev", "port": 5173 },
      { "name": "api", "dir": "backend", "command": "uvicorn main:app --port 8000", "port": 8000 }
    ]
  }
]
```

**Open** goes to the first service. A service with an empty `command` is only watched: use it when one command
(say, `npm run dev` with `concurrently`) starts several servers and you still want a dot for each port. The older
single-service form, `"command"` and `"port"` on the app itself, is still read.

## Good to know

- **"Running" means "something answers on that port".** If another program uses the port, the app shows as
  running, and **Stop** stops whatever is listening there. Give each app its own port.
- Apps keep running if the panel stops; the panel finds them again by their port.
- The folder dialog uses PowerShell on Windows, `osascript` on macOS and `zenity` or `kdialog` on Linux. Without
  either on Linux, type or paste the path.
- Python apps get `PYTHONUNBUFFERED=1`, otherwise their output only reaches the log when the buffer fills.

## How it's built

Plain Node (20+) and one HTML page, no dependencies and no build step. The platform modules are type-checked
with `// @ts-check` and JSDoc.

| File | Role |
| --- | --- |
| `server.mjs` | HTTP API and static page, bound to `127.0.0.1`, with a Host check against DNS rebinding and a custom header on every POST against cross-site requests |
| `lib.mjs` | detection, scan planning, validation (pure functions, most of the tests) |
| `proc.mjs` | the per-OS process layer: who listens on a port (`netstat`, `lsof`, `ss`), killing a tree (`taskkill /T`, process groups) |
| `desktop.mjs` | folder dialog and start-at-login per OS |
| `config.mjs` | config folder per OS, first-run migration |
| `messages.mjs` | English and Portuguese texts, shared by the page and the server |
| `index.html` | the whole UI |

A few decisions worth explaining:

- **Process groups on macOS/Linux.** Apps start through a shell in their own process group, so stopping one
  signals the group: the shell, `npm` and the real server all go, politely first (SIGTERM) and by force after
  3 s. On Windows `taskkill /T` does the same.
- **The port is the source of truth.** The panel doesn't keep PIDs on disk; it asks the OS who listens on the
  port. That's why it can stop an app it didn't start, and why a restart of the panel loses nothing.
- **Detection is a guess, shown before saving.** Every detected value lands in an editable form or a checklist,
  never straight into the config.

## Development

```sh
node --test      # unit tests + real processes + the HTTP API end to end
```

CI runs the suite on Windows, macOS and Linux with Node 20 and 22. The process tests start real servers through
a shell and check that stopping them frees the port and leaves no process behind.

## License

MIT
