# PACE (Personalized Adaptive Course Engine)

*Learn at your own PACE.*

A local AI tutor that works out how you learn, then teaches you anything. Type what you want to learn: PACE checks honestly whether it can teach it, plans a course for you to approve, writes lessons that are checked by separate AI calls before you see them, grades your answers, and brings each idea back for review just before you would forget it. It runs in its own window on your PC, and you choose its AI engine: the [Claude Code](https://claude.com/claude-code) on your computer, your own Anthropic API key, or any service that speaks the OpenAI chat API (OpenAI, Gemini, OpenRouter, Groq, or a model on your own PC through Ollama or LM Studio).

![Today: reviews first, then your lesson](docs/images/today.jpg)

> **Early, unsigned, Windows only.** PACE works end to end and is covered by a large automated test suite, but no real learner has used it yet, and most of its newer parts have only run in Demo mode. [`docs/STATUS.md`](docs/STATUS.md) says exactly what has and hasn't been checked.

## What it does

- **Any subject.** Languages, maths, code, music theory, writing systems, a syllabus of your own. A teachability check says plainly what PACE can and can't teach before it plans anything.
- **A course you approve.** A concept map grouped into levels and units, with a short placement if you already know some of it.
- **Attempt first, then teach.** Each idea starts with your own guess. Lessons are written by one AI call and checked by two more (one answers the questions blind) before they are published.
- **Spaced review** with FSRS, planned into a daily Today page: reviews first, then your lesson.
- **A tutor that coaches rather than tells.** It gives a practice answer if you ask, and never gives away the answer to a check or review you haven't tried.
- **It learns how to teach you.** A short questionnaire, optional memory activities and quiet experiments inside your lessons compare two ways of teaching. Any change is put to you first, and can be undone.
- **More than text:** interactive explainers, code exercises run in a sealed browser sandbox (Python, JavaScript, TypeScript, HTML and CSS, SQL), music notation and ear training, answering by voice, clapping or MIDI, drawing, and writing Chinese and Japanese characters stroke by stroke.
- **Your data stays on your computer.** What leaves it is what the AI engine you chose sends to its service, and, only if you pair one, what your own phone or tablet opens through your private Tailscale network. Settings → What was sent lists the latest 100 requests to the AI engine, with their full text for 30 days.

| | | |
|---|---|---|
| ![Welcome](docs/images/welcome.jpg) | ![A code exercise](docs/images/python-passed-run.png) | ![An interactive explainer](docs/images/parameter_slider.png) |
| ![Skills](docs/images/skills.jpg) | ![Stroke order practice](docs/images/trace.png) | |

## Why it works this way

PACE is built on published learning research, and every design choice is written down with its reasoning:

- [`docs/LEARNING_SCIENCE.md`](docs/LEARNING_SCIENCE.md): the research behind each choice (retrieval practice, spacing, worked examples, attempting first) and how far the app's own evidence goes.
- [`docs/OPEN_SOURCE_RESEARCH.md`](docs/OPEN_SOURCE_RESEARCH.md): the libraries, data and prior art that were compared, and why each was chosen or rejected.
- [`docs/DECISIONS.md`](docs/DECISIONS.md): every product decision with its reason, and a dated log of changes.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): how the pieces fit together.
- [`docs/README.md`](docs/README.md) lists everything else: the simulations, the grader audit, the benchmark and the device test sheet.

## Get started

You need Windows, Microsoft Edge or Chrome, and one AI engine: [Claude Code](https://claude.com/claude-code) installed and signed in, an Anthropic API key, or an OpenAI-compatible service (a key for one, or Ollama or LM Studio on your own PC). PACE asks which one to use the first time it opens.

1. **Node 24.** The project uses its own copy in `.tools\node`, so it never touches a system-wide Node. To recreate it, download `node-v24.22.2-win-x64.zip` from nodejs.org, check its SHA-256 against `SHASUMS256.txt` on the same page, and unzip it to `.tools\node`.
2. **pnpm:** `.tools\node\npm install -g pnpm`
3. **Install and build** (with `.tools\node` first on your PATH):

   ```bash
   pnpm install
   ```

   ```bash
   pnpm build
   ```

4. **Start it:** `pnpm start` builds, starts the local server and opens PACE in its own window.
5. **Optional, a desktop shortcut:** `pnpm shortcut`

Turn on **Demo mode** (on the welcome screen or in Settings) to try PACE with bundled sample content and no AI calls.

## Commands

| Command | What it does |
|---|---|
| `pnpm start` | Build, start the server, and open the app window |
| `pnpm dev` | Development mode with hot reload (web on port 5173, server on 5317). Set `PACE_DEV=1` first, then open the "Development window" address the server prints |
| `pnpm test` | Unit tests. They use a mock AI engine and never call Claude |
| `pnpm e2e` | End-to-end tests in Edge, against a throwaway copy in Demo mode |
| `pnpm lint` / `pnpm typecheck` | Static checks |
| `pnpm licenses:check` | Fails on GPL, AGPL, non-commercial or unknown licenses |
| `pnpm prove:tutor` | Checks the tutor's streaming tool protocol through the real Claude Code (3 small calls) |
| `pnpm try:skill "<subject>"` | Runs one subject through the real course planner and prints the result, the time and the usage (4 larger calls; add `--mock` for none) |
| `pnpm eval:benchmark` | Runs 24 subjects through the course planner and the first lesson, and writes `docs/BENCHMARK.md`. It says how many AI calls it would make and stops; add `--yes` to go ahead, or `--mock` to try the harness with none |
| `pnpm eval:grader` | Audits the answer grader against a gold set of 89 graded answers and saves the result under `evals/results/`. Like the benchmark, it stops and says how many calls it would make unless you add `--yes` (or `--mock`). `--render <saved audit> --to <file>` writes a saved audit's report again with no AI call |
| `pnpm run ci` | Lint, type-check, unit tests and the license check |
| `pnpm package` | Builds the Windows installer (`apps\desktop\dist\release`). Not part of `pnpm run ci` |
| `pnpm --filter @pace/desktop smoke` | Runs the packaged app with no window and checks it from outside. Needs `pnpm package` first |

## How the AI engine works

PACE does not come with an AI of its own. You bring one. PACE asks which on its first page and picks none for you; until you choose, it runs nothing. You can change it in Settings → AI engine:

| Engine | What you need | What it costs |
|---|---|---|
| **Claude Code** | Claude Code installed and signed in on this computer | Counts against your Claude plan's usage limits |
| **Anthropic API** | An API key from the Anthropic Console | Billed by Anthropic per use |
| **OpenAI-compatible** | The service's address, a key if it needs one, and a model name for each of PACE's three levels. Presets fill in the address for OpenAI, Gemini, OpenRouter, Groq, Ollama and LM Studio | Whatever that service charges; nothing for a model on your own PC |

- **Each piece of AI work is a separate call** with no tools: the engine can't touch your files, run commands, or use your Claude Code skills, hooks or project instructions. You never see a chat.
- **Small and free models write weaker lessons.** Every lesson is still checked by a second call before you see it, so a weak model mostly means more lessons are rejected and written again. The strongest models you can use give the best results.
- **API keys stay on this computer,** in `%USERPROFILE%\.pace\engine-keys.json`, apart from your learning data. On Windows each key is sealed for your Windows account (DPAPI), so another account on the computer can't read it. A key is sent only to the service it was saved for (change the address to another service and the old key is not sent there), is never shown again after you save it, and is never sent to a paired phone or tablet. An Anthropic key is only ever sent to `api.anthropic.com`. A service address must use `https`, unless it is on this computer (`http://127.0.0.1`, `localhost`).
- **The app never asks for, reads or stores your Claude Code sign-in.** With Claude Code, PACE calls the copy you installed and signed in to yourself (`claude -p`). Nobody else's requests go through your plan, and there is no server of ours in between. Check Anthropic's current terms for your own plan before you use it (`docs/DECISIONS.md`, D3).
- **Settings → Usage** shows the app's own daily caps, whichever engine you use; with Claude Code, Settings → AI engine also shows your plan's limits.
- **Demo mode** swaps in bundled sample content and makes no AI calls. The sample course changes with a few words in the skill's name, to show parts of the app: a name with "refresher" or "brushing up" in it gets a second unit that starts with a quick check, one with "picking up" in it starts at its second level, and its quick check asks about something the first level teaches, one with "jumping into" in it also has a quick check beside its very first lesson, one with "chart" in it has ideas that a picture fits, one that names a programming language and says "several files" gets a project of several files, and one with "SQL" in it gets a project handed in as SQL once its lessons have set up tables.

## Privacy

- **Everything is stored on this computer,** in `%USERPROFILE%\.pace`.
- **The app only listens on this computer** (127.0.0.1), and gives its session key only to the window it opened itself: each time the server starts it makes a new secret, writes it to the data folder for the launcher, and a window opened any other way (through a port forward, say) gets nothing. See `docs/ARCHITECTURE.md`, "The launch secret". Other devices can reach it only if you turn on Settings → Other devices and run the Tailscale command it shows, and then only the devices you have paired. Three local ports are used: 5317 the app, 5318 the code sandbox, and 5319 the door for other devices, open only while that setting is on.
- **The installed app's window makes no request off this computer:** every request that is not to the app's own server or the code sandbox is refused, and spell-checking is off.
- **Your own material** is sent to the AI engine in parts (never more than about 20,000 characters in a call), only when a course is planned and a lesson is written and checked. It is kept on this computer and shows under "What was sent". Removing it stops it being sent; lessons already written keep what they took.
- **What leaves the computer is what the AI engine you chose sends to its service** (Anthropic, or the OpenAI-compatible service you named; nothing at all for a model on your own PC), plus, if you turn on remote access and pair a device, what that device opens. Settings → What was sent lists the latest 100 requests to the AI engine. Their full text is kept for 30 days, then removed; the row (task, model, usage) stays.
- **Profiles keep learning separate; they aren't private** from other people using this computer, or from a device you have paired.
- **You can take a profile's data with you.** Settings → Data exports everything a profile has learned as one file you can restore on this or another computer, with a readable summary beside it.

## Install it as a program (Windows)

PACE can also be installed like any other program. Nobody has run the installer yet; it was built and its contents checked.

1. Build the installer in this folder:

   ```bash
   pnpm package
   ```

   It takes about ten minutes. The first time, it downloads the Electron runtime (about 150 MB) and the installer tool. The result is `apps\desktop\dist\release\PACE-Setup-0.1.0.exe`.
2. Double-click it. **It is not signed,** so Windows shows "Windows protected your PC": choose "More info", then "Run anyway". It installs for your user only, asks for no administrator rights, and needs about 520 MB.
3. Open "PACE Desktop" from the Start menu.

- It uses the same data folder (`%USERPROFILE%\.pace`) as the copy run from this folder, so your profiles are there. Do not run both at once; the installed app notices and says so.
- You still need an AI engine (Claude Code, an Anthropic API key, or an OpenAI-compatible service). The installer contains none of them.
- Closing the window closes PACE and stops its server, unless you turn on "keep PACE running in the background" (Settings → Reminders), which keeps a tray icon.
- **Reminders:** one quiet notification a day when reviews are due, only from the installed app, off by default, per profile, at a time you choose (Settings → Reminders). PACE does not start with Windows.
- To remove it: Windows Settings → Apps → PACE. Your data folder is left alone.
- There are no automatic updates: build a new installer and run it over the old one.

## Use PACE on your phone

PACE can be opened on your phone or tablet through [Tailscale](https://tailscale.com), a private network between your own devices. It is off unless you turn it on, and nothing has been tried on a real phone yet.

1. Install Tailscale on the computer and the phone and sign both in to the same network.
2. In PACE: Settings → Other devices → Turn this on.
3. Run the one command the page shows, in PowerShell. PACE never runs it for you and never changes anything in Tailscale. It adds one address and leaves any other address you already publish as it is.
4. Press "Look again", then "Use this address". Name the phone and press "Show a pairing code".
5. On the phone, with Tailscale on, open the address and type the eight digits.

- Only devices you pair this way can use PACE, and you can remove one at any time. A paired device can open every profile.
- Everything stays stored on the computer, and PACE must be running there.
- Code exercises are done at the computer: on a phone they are "left for the computer" and never count against you. Backups, the AI engine's settings and the pairing of devices are also set at the computer only.
- **Never use Tailscale Funnel for this address:** Funnel publishes to the whole internet.
- **Publish nothing you don't trust on the same Tailscale name.** A paired device's sign-in cookie goes to every HTTPS address on that name, whatever the port, and it is a full sign-in. A device that hasn't opened PACE for 400 days has to be paired again.
- To stop: the "take it away" command on the same page, then turn the setting off.

## Teach from your own material

Add your notes, a chapter or a syllabus to a skill, when you create it or later from its page: pasted text, a `.txt` or `.md` file, or a PDF.

- The course is planned from it, each unit says whether it rests on your material, and a lesson says which part each explanation comes from. Where your material and the AI engine disagree, the lesson teaches your material's version and shows a note.
- Limits: 6 pieces a skill, 150,000 characters each, 300,000 a skill, a PDF up to 10 MB and 200 pages. Only the text of a PDF is read; scanned pages, tables and pictures are not.
- Material added after a course is planned is used by the lessons written from then on; it does not re-plan the outline. Exams, placement, the project and the tutor do not use it.
- **So far in Demo mode only: no real model has read a file.**

## Share a course, and back up your profiles

- **A course as a file.** A course's page has "Save the course as a file". Another profile, or you on another computer, takes it in from the Skills page as a new course with nothing started, with no AI call. The file holds the course, not the learner: no answers, results, notes or name. A course written from your own material leaves the material behind, with every pointer into it; its lessons can still repeat short parts of it, so read them before you pass the file on. Code in an imported lesson is run in the sandbox here before the lesson is offered.
- **Automatic backups.** Settings → Data and privacy. Off by default: name a folder (best on another disk), choose daily or weekly and how many to keep. One file per profile is written while the app is open. To restore, use "Import a profile from a file". Only backups PACE wrote itself are ever removed from the folder. A backup is not encrypted and holds no uploaded pictures.
- **Older files still open.** A profile export or backup written by an earlier version of PACE is brought up to this version when it is imported, through the same steps the database itself went through. A file from a newer version is refused.

## Project layout

| Path | Contents |
|---|---|
| `spec/` (start with `00-overview.md`), `docs/DECISIONS.md` | The specification. `DECISIONS.md` is the source of truth |
| `docs/` | The research, the design reasoning, the checks and the status (start at `docs/README.md`) |
| `evals/` | The grader's gold set and a saved audit and benchmark run |
| `runtime-prompts/` | The prompts the app sends to the AI |
| `apps/server` | The local server (Hono) |
| `apps/web` | The app window's interface (React) |
| `apps/launcher` | The shortcut's launcher |
| `apps/desktop` | The installed app's shell (Electron) and the scripts that package it |
| `packages/core` | Task system, jobs, prompts, usage budget. No network code |
| `packages/ai` | The engines: Claude Code, the Anthropic API, OpenAI-compatible services, and the mock engine for Demo mode |
| `packages/db` | The SQLite schema and migrations |
| `e2e/` | End-to-end tests |

## Credits and license

PACE is released under the [MIT License](LICENSE). Some ideas, prompt wording and the grader's gold set are adapted from [nagisanzenin/engram](https://github.com/nagisanzenin/engram) (MIT), as listed in [`docs/ADOPTED_FROM_ENGRAM_PLUGIN.md`](docs/ADOPTED_FROM_ENGRAM_PLUGIN.md). Third-party packages and data are listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) and [`LICENSES/`](LICENSES/).

PACE is an independent project. It is not made, endorsed or supported by Anthropic. Claude and Claude Code are trademarks of Anthropic.
