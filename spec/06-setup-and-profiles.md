# 6. The app window, first run and profiles

## 6.1 Running in its own window (DECISIONS D2)

**The desktop shortcut** is created by `pnpm shortcut`, which writes a `.lnk` to the desktop and the Start menu using the app icon. It runs `apps/launcher`.

**What the launcher does:**
1. Checks `http://127.0.0.1:5317/health`. If the server isn't running, it starts it as a background process with no console window, logging to `%USERPROFILE%\.pace\logs\`, and waits until it is healthy (up to 20 seconds).
2. Opens the app window, trying in this order:
   1. Microsoft Edge: `msedge --app=http://127.0.0.1:5317 --user-data-dir=%USERPROFILE%\.pace\browser`. Edge is always present on Windows.
   2. Chrome with the same flags.
   3. The default browser, as a normal tab.

   The dedicated `--user-data-dir` keeps the app's site permissions (microphone, MIDI) and storage separate from the owner's normal browsing, and makes the window behave like a standalone app with its own taskbar icon.
3. Exits. The server keeps running for background jobs. It shuts itself down after 2 hours with no open window and no running job (configurable), and a tray icon is not required.

**Installing as an app:** the PWA manifest also lets the owner "Install app" from Edge or Chrome. Both routes open the same window.

**Remembering the window:** size and position are remembered by the browser profile.

**Single instance:** a second launch focuses the existing window instead of opening another one (use a `BroadcastChannel` ping from the page).

**Electron** packaging is optional (Phase 6). Nothing in the app may depend on browser chrome being present.

## 6.2 First run

1. **Welcome:** one paragraph on what the app does, then the privacy explainer:

   > "Everything stays on this computer. The only data that leaves it is what the AI engine you choose sends to its service to write lessons and grade answers, and you can inspect every request."
2. **Choose an AI engine** (DECISIONS, 2026-12-21): Claude Code, an Anthropic API key, or an OpenAI-compatible service. None is picked beforehand, and nothing is run or looked for until the owner chooses.
   - It then runs that engine's `status()`. For Claude Code there are three outcomes:
     - ready (with the version);
     - not installed (with a link to the official install page);
     - not signed in ("open a terminal and run `claude`, then sign in").
   - **The app never asks for, reads or stores a Claude sign-in.** An API key is kept only by the server, sealed for the owner's Windows account. A **Demo mode** button uses the mock provider with bundled sample content.
3. **Create a profile:** display name, age range (used for tone and content appropriateness), instruction language, timezone, and default daily minutes.
4. **Learner assessment part 1** (about 6 minutes, spec/07), or "Skip for now". Lessons don't require it.
5. **Add your first Skill.**

## 6.3 Local profiles (DECISIONS D5)

- **Several profiles,** switchable from the header. There are no PINs.
- **A one-line note on the profile switcher:** "Profiles keep learning separate; they aren't private from other people using this computer."
- **Data control per profile:** export everything (JSON, plus a Markdown "Learner Passport" summary), import, and delete everything. Deleting a profile cascades to its logs, media, receipts and pending jobs. Pending jobs are cancelled first, so they can't write after the delete.

## 6.4 Usage and the engine screen

- **Settings → AI engine:**
  - adapter status;
  - the tier → model map;
  - concurrency;
  - daily caps on background calls and output tokens.
- **Settings → Usage:** calls, tokens and time per task and per day, plus "paused: usage limit" history.

The screen states plainly that Claude Code calls count against the owner's Claude plan limits, and that `total_cost_usd` is a reference figure, not a bill.
