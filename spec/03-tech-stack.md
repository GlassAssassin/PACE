# 3. Tech stack

These choices were checked for license, maintenance and fit in November 2026. The rationale is in `docs/OPEN_SOURCE_RESEARCH.md`. Pin exact versions in the lockfile, and check the current docs before integrating each one. Record any change in `docs/DECISIONS.md`.

## 3.1 Core (Phases 0–3)

| Area | Choice |
|---|---|
| Runtime | **Node 24 LTS minimum** (`"engines": { "node": ">=24" }`). ts-fsrs 6 and its optimizer need Node 24. Install it with a version manager (fnm or nvm-windows) so other projects can stay on Node 22. CI runs on Node 24 |
| Language and repo | TypeScript everywhere, in a **pnpm workspace monorepo**. Enable pnpm through corepack |
| `apps/web` | React, Vite, Tailwind, shadcn/ui, React Router, TanStack Query, `vite-plugin-pwa` |
| `apps/server` | Node with **Hono**. Serves the REST API, an SSE stream for job progress, and the built web app. Binds to `127.0.0.1` only |
| `apps/launcher` | A tiny Node script plus a Windows shortcut. It starts the server if it isn't running, waits until it is healthy, then opens the app window (spec/06 §6.1) |
| `packages/core` | Domain logic: task registry, prompts, envelope handling, scoring, trait rules, experiments, scheduling policy, mastery policies, variant generation, Zod (v4) schemas. **No network code:** enforced by a lint rule (spec/12 §12.6) |
| `packages/ai` | The `ProviderAdapter` interface; the **Claude Code adapter** (`claude -p` as a child process, DECISIONS §2.1); the **mock provider**. Later: API adapters through the Vercel AI SDK 7 |
| `packages/db` | SQLite via `better-sqlite3` and Drizzle ORM, with migrations and WAL mode. The data folder defaults to `%USERPROFILE%\.pace\` (configurable) and holds `pace.db`, `media/`, `models/` and `packs/` |
| Spaced repetition | `ts-fsrs` ≥ 6 (the FSRS-7 `DefaultScheduler`, not the deprecated `fsrs()`). Pin an exact version. Personal fitting runs on the server through `@open-spaced-repetition/binding` (spec/09 §9.8) |
| Random numbers | A small seedable PRNG (for example a PCG or xoshiro implementation, license checked). Record its name and version next to every seed |
| Safe expression evaluation | A whitelisted math evaluator for variant templates, `worked_problem` checks and the tutor's `run_check` (spec/08 §8.4). Candidates: mathjs in a locked-down instance, or a small in-house parser. **Needed in Phase 1:** decide at the start of Phase 1 and record why |
| Content rendering | Markdown through `react-markdown` with `rehype-sanitize` (no raw HTML); Mermaid with `securityLevel: 'strict'`; KaTeX with `trust: false`; SVG sanitized by DOMPurify's SVG profile, or rendered as an `<img>` data URL (spec/12 §12.4) |
| Tests and evals | Vitest (unit tests and evals), Playwright (end-to-end tests against the mock provider), fast-check (property tests for state transitions) |

## 3.2 Add-ons (Phases 4–5)

These are unchanged from the original research. The details are in spec/10.

| Area | Choice |
|---|---|
| Code runner | Pyodide (self-hosted, in module Web Workers); JS in a Worker plus `quickjs-emscripten` for capped evaluation; TS through `sucrase` or `ts-blank-space`; SQL through `sql.js` (PGlite optional). **Everything runs on the separate sandbox origin** |
| Code editor | CodeMirror 6 through `@uiw/react-codemirror` (not Monaco, which doesn't support mobile browsers) |
| Audio and music | Tone.js and `smplr`, with self-hosted samples: Splendid Grand piano (public domain), FluidR3_GM (CC BY 3.0), VCSL (CC0). `tonal` for theory and deterministic checks. `abcjs` for notation; VexFlow 5 for note entry; `alphaTab` (MPL-2.0, unmodified, lazy-loaded) for advanced tab; `svguitar` plus `chords-db` |
| Pitch and timing | `pitchy`; our own AudioWorklet onset detector; per-device latency calibration; optionally Basic Pitch (ONNX) for recorded polyphonic takes |
| MIDI | `webmidi` (WEBMIDI.js) and `@tonejs/midi` |
| Speech-to-text | Local first: Chrome's on-device recognition where available, then `@huggingface/transformers` (Whisper or Moonshine), with `@ricky0123/vad-web`; `sherpa-onnx` WASM optional for Chinese, Japanese and Korean. Cloud recognition only on opt-in, labeled |
| Text-to-speech | Browser voices, **local voices only by default** (`SpeechSynthesisVoice.localService`), with remote voices on consent. Neural voices are optional downloads |
| Pronunciation | A wav2vec2 phoneme recognizer through transformers.js, checked against CMUdict or ipa-dict. It reports "possible issues", never scores |
| Handwriting | `hanzi-writer` with `hanzi-writer-data` (Arphic license, in its own folder), AnimCJK-derived Japanese data, and `perfect-freehand` |
| Vision | `@mediapipe/tasks-vision` (hand and pose), with self-hosted model files |

## 3.3 Later (Phase 6)

- **API adapters:** the Vercel AI SDK 7 (`ai`, `@ai-sdk/anthropic`, `/openai`, `/google`, `/openai-compatible`), with a bundled, dated price snapshot from models.dev or `@pydantic/genai-prices`.
- **Secrets:** `@napi-rs/keyring`, with Windows Credential Manager on Windows; on Linux, Secret Service only.
- **MCP:** the official TypeScript SDK v2 (`@modelcontextprotocol/server`), `@modelcontextprotocol/ext-apps` and `.mcpb` packaging.
- **HTTPS for LAN:** mkcert or Tailscale Serve.
- **Optional:** Electron packaging; the Docker code runner.

## 3.4 Do not use

- **Licensing:** WebAudioFont, pitchfinder, aubio, Essentia.js, Judge0, Allosaurus, HanziLookupJS, and espeak-ng or the `phonemizer` npm package (GPL or AGPL); WebContainers, tldraw and ml5.js (proprietary or restricted terms).
- **Wrong tool for the job:**
  - Monaco: no mobile support.
  - Sandpack: needs a hosted bundler.
  - Mastra: enterprise-licensed parts, and more than we need.
  - FastMCP: old MCP spec only.
  - jsdom or happy-dom running untrusted scripts on the server: not a sandbox.
- **Stale:** keytar, vosk-browser, TF.js pose-detection, soundfont-player, teoria, Magenta.js.
- **Any unlicensed or star-inflated repository** (the warning in `docs/OPEN_SOURCE_RESEARCH.md`).

## 3.5 Commands

- `pnpm install && pnpm start`: build, then serve on `http://127.0.0.1:5317` and open the app window.
- `pnpm dev`: development mode with hot reload.
- `pnpm test`: unit tests.
- `pnpm e2e`: Playwright tests against the mock provider.
- `pnpm eval`: the benchmark and grader evals. They use Claude Code and spend subscription usage, so always confirm first.
- `pnpm shortcut`: (re)create the desktop shortcut.
