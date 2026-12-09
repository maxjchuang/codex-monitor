# codex-monitor

Watch and drive the **Codex desktop app** on your machine — from a DSH sidebar panel, or from the
command line.

Codex runs long tasks in several windows at once. This tool answers three questions without you
switching between them: which sessions are still running, what each one is doing right now, and —
the one that actually bites — **which one is blocked waiting for your answer**.

It can also send work into any existing session, or start a new one.

![The Codex monitor page in DSH](docs/panel.png)

## What you get

- **A sidebar entry with a live badge.** A dot appears while any session waits for you, and the
  count rides along in the row's accessible label. The badge keeps working while the panel is
  closed.
- **Every session in one list**, grouped by project, with Codex's own pinned group on top. The list
  sits on the right of the page, away from DSH's own sidebar: two sidebar-shaped columns with two
  identical collapse buttons next to each other is a trap. Waiting sessions float to the top with
  the pending question inline, so you can see what is being asked without opening anything.
- **The full conversation**, rendered the way DSH renders its own: Markdown with tables and code,
  a collapsible “用时” (thinking time) block, the changed-files card with per-file counts, the model
  and reasoning effort, and a status bar with turns, steps, tokens, cache hits and context use.
- **Local files in the transcript open in place.** Codex writes screenshots, sources and folders
  as absolute paths (`[超高行截图](/tmp/…/4001.png)`). Those become links: tap one and the panel
  shows the image (tap again for 1:1), the source at the linked `:line`, or the folder's contents.
- **A working composer.** Type and press Enter. Attach screenshots with `+`, and pick the model and
  reasoning effort from a menu built from Codex's own `model/list`. Options Codex offered are listed
  as buttons that *fill the box* — they never send on their own.
- **It fits on a phone.** Below 768px the session list becomes a drawer that slides in from the
  right, and the composer stays put.

## Two front ends, one implementation

| | |
|---|---|
| **DSH plugin** (`plugin/`) | A left-sidebar entry with a live badge, plus a full page listing every session. No terminal needed. |
| **CLI** (`codex_ctl.py`) | The same data as text/JSON, for scripting and for agents. |

Both are thin adapters over `codex_ctl.py`. That is deliberate: an earlier version kept two copies
of the liveness logic and they drifted apart, so the UI and the CLI disagreed about whether the
same session was running. There is now exactly one implementation, and the plugin prefers the
repo-root script when it is present.

## Why this exists

Codex's own status fields are not trustworthy for this:

- The desktop app persists an **in-flight turn as `interrupted`**, so `turn.status` says “stopped”
  while the agent is happily running.
- The `inProgress` flag in `thread_history_1.sqlite` **lags by minutes**.

Using either alone gives wrong answers, so `live_state` weighs them in a deliberate order:

1. **A pending question wins** — Codex has genuinely stopped, whatever the timestamps say.
2. **A terminal `turn.status`** (`completed` / `failed`) is final — no heartbeat can override it.
   This ordering matters: in practice almost every completed turn has its last activity well under
   the heartbeat window, so letting the heartbeat win would report finished work as still running.
3. **`inProgress`** means running.
4. Only `interrupted`/unknown falls back to the **activity heartbeat**, with a deliberately wide
   window: long commands and sub-agents routinely go quiet for minutes without being stuck.

## The DSH plugin

### Install

In DSH: **Settings → Plugins → Add plugin**, pick the `plugin/` directory from this repo, enable
**Codex monitor**, then reload the page (or restart the app). A terminal-style icon appears in the
left sidebar.

The bundle is a local directory, so it is registered as a `link:` dependency of the profile and
edits under `plugin/` are live after a reload. `sync-plugin.sh` mirrors `codex_ctl.py` into
`plugin/` — the plugin has to carry its own copy to install standalone.

### The session list

- Grouped by project, with the pinned group first; switch to **按最近** (recent) for a flat list.
- A coloured state dot per row: running, waiting for you, finished, failed.
- Waiting rows show Codex's question inline, and sort above everything else.
- Archived sessions are hidden, exactly as in Codex's own sidebar.
- Scroll to the bottom to load more; the page opens on the session you were last reading.

### Reading a session

- A session opens on its latest turn with one page of history, sized to fill a phone screen rather
  than to carry the whole conversation. Reaching the top edge pulls the page before it — by
  scrolling up, by dragging down once the transcript is already at the top, or with the wheel on a
  desktop — and there is no "load earlier" button to press. The view stays on the message you were
  reading while the older page is spliced in above it.
- A run of commands and edits collapses into one `用时` block you can expand.
- Links to local files are clickable. The browser cannot open `file://`, so the plugin asks its own
  backend for the bytes: images come back as a data URL, text with line numbers, folders as a
  one-level listing. A link ending in `:149` scrolls to that line. Paths are resolved and checked
  against an allowlist (`~`, `/tmp`, `/private/tmp`, `/private/var/folders`) before anything is
  read — a symlink pointing outside it is refused, and relative link targets stay plain text.
  Images open fitted to the panel with a *点一下看原尺寸* hint; tapping toggles 1:1 for reading
  detail, and long source lines wrap instead of scrolling sideways. **PDFs** open page by page —
  the backend rasterises each page with macOS's own PDFKit, so the phone (whose WebView has no PDF
  viewer) sees exactly what the desktop sees, and pages are fetched as you reach them instead of
  the whole document at once. **HTML** files open in a sandboxed iframe with their local CSS, JS
  and images inlined, so an exported report or a saved page renders in place. This only ever
  *reads* local files; it never writes to Codex's own data.

### Sending work

- Enter sends, Shift+Enter inserts a newline. Messages append a new turn — they never interrupt one
  that is already running.
- Your message appears immediately with a spinner, and turns into a red `!` if it did not get
  through. Nothing is fire-and-forget: a failed send leaves your text in the box.
- Receipts are shown **in the status bar only**, never as fake bubbles in the transcript.

### Attachments and the model picker

Both controls are real, but what they can do depends on who holds the session — the same split as
the table below:

| | held by the desktop app | held by nobody (the plugin dispatches) |
|---|---|---|
| images | the message carries a file list with **absolute paths**, and Codex opens each one with its own `view_image` | sent as native `localImage` inputs, the same thing Codex's own composer sends when you drop a file in |
| model / effort | the chip is disabled and says why: the app owns the thread's model, and `codex queue` has no override flag | sent as `model` / `effort` on `turn/start`; Codex persists them to the session, so its own window shows the new model too |
| text | always | always |

The model list is not hard-coded. It comes from the app-server's `model/list`, so a model Codex
ships tomorrow is in the menu tomorrow, with that model's own effort levels — the live catalog
lists 8 models today, from `GPT-6.2 Sol` to `GPT-5.6 Luna`, with up to six levels
(`低 中 高 很高 最高 极致`). Picking a model keeps the effort the session already had when the new
model supports it, and falls back to that model's default when it does not.

Images are uploaded to `~/.codex-monitor/uploads/` first (png / jpeg / webp / gif, 8MB, downscaled
to 1568px on the long edge in the browser before upload). A message with only images sends
`请看这些图。` as its text. When the desktop app is the one holding the thread, the receipt says the
image went over as a path; when a model the app ignores was chosen, the receipt says it did not take
effect — the status bar never claims a model was applied when it was not.

![The composer with the model menu open](docs/panel-composer.png)

### How a message actually reaches Codex

Whoever holds the session decides the route — this is the part that used to be wrong:

| The session is held by | What the plugin does |
|---|---|
| the Codex desktop app | hands the message to it with `codex queue --thread <id> --message <text>`, so the app receives and runs it exactly as if you typed there |
| nobody | spawns a detached `codex_ctl.py` process that resumes the thread and pushes the turn; HTTP returns immediately, the work survives a server restart |
| another process | refuses with 409 and a plain-language reason: *“这个会话正被别的进程占着，现在发不进去。等它那一轮结束再发。”* |

There is no internal queue any more. An earlier version queued into its own SQLite file and waited
for the writer lock; that meant a message could sit invisible for minutes, and it duplicated a
queue Codex already has. Now the plugin only reports what actually happened.

`codex queue` exits `0` even when it fails — only an `Error:` line distinguishes failure — so the
`Queued message <id> for thread <id>.` receipt is parsed, not assumed. A timeout or a receipt for a
different thread is reported as *possibly queued* (HTTP 202, “确认一下，不要重复发送”) and is
**never** resent automatically.

A dispatch record is written to `~/.codex-monitor/dispatches/<thread>.json` *before* the message is
queued. A background pump then matches the message body in the transcript and moves it through
`queued → running → completed / failed`, which is what the status bar shows. Nothing is appended to
the message itself: markers like `[cxm:…]` used to leak into the user's own Codex window as
garbage, and are stripped at read time if an old one is still around.

### Design notes

- **The plugin does not answer for you.** It surfaces the options so you can decide.
- **Dispatch outlives the server.** Reads go through one resident `codex_ctl.py serve` child per app
  run. A dispatched turn runs in a process detached from it, because an app-server dies with the
  process that spawned it and Codex then marks the in-flight turn `interrupted` on the way out —
  which looked like “I sent work and the task stopped by itself”.
- **Polling** — every 5s while something is running or you are typing, otherwise every 30s; paused
  while the tab is hidden, aborted on unmount.
- **PDF is rendered, not embedded.** A desktop browser can display a PDF in an `<embed>`, but the
  phone app is a WebView with no PDF viewer, so that path showed a blank rectangle. Instead
  `codex_ctl.py` draws each page to an image through the system's PDFKit (a ~25-line JXA helper, no
  extra dependency) at 1400px wide, JPEG at q0.82 — a text page is ~240KB that way and ~1.4MB as
  a PNG, which matters on a phone — and caches it in the temp directory; the client asks for page
  1, then for the next page as you scroll. Tap a page to read it at 1:1.
- **Previewed HTML is untrusted input.** It runs in an iframe with `sandbox="allow-scripts"` — an
  opaque origin, so it cannot reach the DSH page, its storage or its cookies — and its local
  assets are inlined at read time because a sandboxed frame's requests carry no session. What may
  be inlined is deliberately narrow: only files inside the HTML's own folder, and only page parts
  (images, scripts, styles, fonts), so a page someone sends you cannot pull a document out of your
  home directory and post it somewhere. The same origin is why the write routes (`send`,
  `upload`) reject `Origin: null`: otherwise a saved HTML page could drive Codex on your behalf
  even though it cannot read the response.
- **A bad payload cannot blank the page.** Plugin pages render inside the host's own React tree, so
  a single uncaught render error unmounts the whole app and leaves a white screen until you
  reconnect. The page and the sidebar icon now sit inside an error boundary, and every payload
  field is normalised before it is used: a shape the backend never sends shows a small card with
  the error and a Retry button instead of taking the page down.
- **One page of history, not all of it.** A long session is 200 items and 590KB of JSON; the page
  only needs the last screenful, and the rest arrives when you scroll up. The first open now asks
  for 12 entries (7KB) instead of everything (228KB) — and the server's resident process is warmed
  when the plugin loads, so the first tap does not pay for a Python start.

## Mobile

The same page at phone width: the list becomes a drawer, the composer and status bar stay pinned to
the bottom. Below 480px the stats also drop the cache-hit segment so the rest fits on one line.

The shell insets every plugin page 48px from the top on phones, leaving that band to its own floating
sidebar button — on a page with its own header that reads as an empty stripe. So in drawer mode the
page takes the band back: the title row moves up into it, the title is centred with 84px of
clearance on each side — the shell's floating button on the left, the state chip and the list
toggle on the right — and the host's `data-sidebar-drawer` / `data-global-panel` attributes decide
when that applies (no breakpoint of our own). The two desktop shells that reserve that band themselves —
macOS (`data-platform="darwin"`) and the Windows title bar — are excluded, so the desktop layout is
untouched.

Older pages load themselves, so the transcript has no "load earlier" bar above it: reaching the top
edge — scrolling, or dragging down when it is already there — asks for the page before it, and
nothing appears while that page is on its way. The transcript also keeps the pull gesture to itself
(`overscroll-behavior: contain`), so a pull at the edge fetches history instead of reloading the
whole page.

<img src="docs/panel-mobile.png" alt="The Codex monitor page at phone width" width="320">

## CLI

```bash
python3 codex_ctl.py list                       # who is running, who is waiting
python3 codex_ctl.py status --thread ID         # what one session is stuck on
python3 codex_ctl.py watch                      # follow along, print only changes
python3 codex_ctl.py watch --once               # single snapshot
python3 codex_ctl.py send --thread ID --message "keep going" --wait 120
python3 codex_ctl.py send --thread ID --message "why is this failing?" \
  --image ~/Desktop/shot.png --model gpt-6.2-astra --effort high
python3 codex_ctl.py new --cwd ~/proj --message "run the tests" --wait 300
python3 codex_ctl.py serve                      # long-lived JSON server used by the plugin
```

`list --json`, `status --json`, and `send --json` emit machine-readable output. `send --json`
reports refusal as `{"ok": false, "error": …}` on a non-zero exit, which is what lets the UI tell a
real dispatch from a failed one.

Sample `list` output:

```
本机 Codex 会话 6 个 · 正在跑 3 · 等你回复 1

▶ 正在跑      18:16  my-project          Refactor the auth middleware
                  id=01a1f73d-de97-7ca1-9831-e5973f9772cf
❓ 等你答      18:16  other-project       Port the settings page
                  ↳ Delete the stray record rec123, or keep it for testing?
                  id=01a1f73c-cd9d-76a3-be71-ad484f137417
```

## How it works

Three channels, because no single one is enough:

| Channel | Source | Used for |
|---|---|---|
| Control | `codex queue` for app-owned sessions, otherwise `codex app-server` over JSON-RPC stdio | sending turns |
| Listing | `~/.codex/state_5.sqlite` (read-only) | sessions, titles, projects, pinning, model, archived flag |
| Telemetry | `~/.codex/thread_history_1.sqlite` (read-only) | live actions: commands run, files changed, sub-agents, questions, heartbeat |

All of it reads the same `~/.codex` store the desktop app uses, so what you see here is what you
see in the Codex window.

### Why not `codex app-server proxy`

`proxy` attaches to the shared daemon, but it fails with `Broken pipe` when the CLI and the desktop
app bundle different Codex versions (e.g. CLI 0.167 vs. bundled 0.171). Each long-lived server
therefore spawns its own `app-server --listen stdio://`. It shares the same store and can append to
the same thread; the cost is roughly 2 seconds of startup, paid once per app run.

Because that app-server holds a writer lock on a thread it is driving, a CLI `send` to the same
thread while such a server is alive fails with `already has an active writer`. That is the 409 case
above — the plugin reports it instead of queueing behind it. Sessions the desktop app owns never hit
this path: they go through `codex queue`.

## Requirements

- macOS with the Codex desktop app (or the `codex` CLI) installed and logged in
- Python 3.8+ (standard library only, no dependencies)
- For the panel: a DSH desktop build with the web UI

## Tests

```bash
python3 -m unittest discover -s tests -v      # 205 tests, no Codex needed
cd plugin && node verify-ui.mjs               # 138 render/structure checks
cd plugin && node verify-markdown.mjs         # 30 Markdown checks
cd plugin && node verify-host.mjs             # 21 host-route checks (needs real Codex data)
cd plugin && node preview.mjs /tmp/panel.png  # render the page from a fixture payload
```

The Python suite builds throwaway SQLite fixtures shaped like Codex's own tables and covers the
liveness ordering, question detection, item parsing, the `codex queue` receipt parsing and the
dispatch reconcile. It never launches Codex.

`verify-ui.mjs` is an offline harness, not a browser test: it proves the module factory registers
its slots and that the page turns a payload into the expected copy. `verify-host.mjs` drives the
host half's HTTP handlers directly against the real database, because that layer is where a dropped
parameter is invisible: `/status` used to ignore `transcript` and hand back the whole conversation,
and `/more` was never registered at all.

The screenshots in this README come from `preview.mjs`, which renders the same markup with the CSS
extracted verbatim from `client.js`, so they cannot drift from what ships.

## Layout

```
codex_ctl.py          # the implementation: CLI, JSON, and the resident server
plugin/               # the DSH plugin (host + client halves)
  index.js            #   spawns codex_ctl.py serve, proxies HTTP routes
  client.js           #   sidebar entry + panel page + all of the CSS
  locale/             #   Plugin Manager copy (zh/en)
  preview.mjs         #   renders the page to a PNG from a fixture
  verify-ui.mjs       #   offline checks for the plugin's structure and copy
  verify-host.mjs     #   drives the host routes against real data
sync-plugin.sh        # mirrors codex_ctl.py into plugin/ for standalone installs
docs/                 # README images and the UI design notes
tests/                # the Python suite
```

## Privacy and safety

- **Read-only on Codex data.** Both SQLite files are opened with `mode=ro`; no schema changes, no
  new indexes, no writes. The only thing this tool writes outside its own source tree is
  `~/.codex-monitor/` (dispatch receipts).
- **Nothing leaves the machine.** The plugin talks to `codex_ctl.py` on localhost and nothing else.
- **Sessions are never deleted, archived or renamed**, and Codex's configuration is never touched.
- **Opening a file link only reads that file.** Paths are realpath-resolved and must sit under `~`,
  `/tmp`, `/private/tmp` or `/private/var/folders`; anything else is refused with a plain message.
- **Questions are never answered for you.** Options fill the composer; you press send.

## Known limits

- `send` **appends a turn**; it does not interrupt a running one.
- Status reflects the local Codex store; sessions driven from another machine will not appear.
- macOS only: writer-lock detection uses `lsof` and `ps` against `ChatGPT.app`/`Codex.app`.
- While the desktop app holds a session, `codex queue` carries text only: the image arrives as a
  path for Codex to open, and the model cannot be changed from here. The picker disables itself and
  says so rather than sending a choice that would be silently dropped.
- Only the absolute paths Codex writes (`/…`, `~/…`, `file://…`) become links. Relative targets and
  `codex://review?…` links stay plain text: a relative path in a transcript is almost always quoted
  documentation rather than a file on this machine, and `codex://` only opens inside the app.
- A few deliberate deviations from DSH's own chat rows: the action row has a copy button but no
  usage pill or branch icon, and paths are shown relative to the session's working directory.

## Using it as a DSH skill

`SKILL.md` registers the CLI as a [DeepSeek Harness](https://github.com/deepseek-ai) skill so an
agent can call it directly. Copy this directory to `~/.agents/skills/codex-monitor/`.

## License

MIT
