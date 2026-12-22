# 10. Media and interaction modules (add-ons; Phases 4–5)

> Revised from the original §10. The changes are in §10.0 (checking capabilities when an activity runs), §10.4 (local voices only by default), §10.5 (the full sandbox policy and the verification queue) and §10.9 (the ungradable outcome). Everything else is unchanged and is checked again when each module is built.

Every module detects whether the browser supports it, degrades gracefully, and requests permissions **just in time** with an explanation. Processing happens **on the device by default**. Recordings are saved **only if the user opts in**.

### 10.0 Model and asset manager

- **Self-host every large asset** under `%USERPROFILE%\.pace\models\` and serve it from the local server. Never fetch at runtime from CDNs or GitHub Pages. This covers speech models, MediaPipe `.task` files, the Pyodide distribution, instrument samples and stroke data.
- Show a **download manager** before anything is downloaded. For each item it shows the name, size, license and what it enables. The user confirms each download and can delete it later.
- Record per-device results in the `capabilities` object (spec/08 §8.2): available STT engines, **local** voices per language, pronunciation tier, supported scripts, landmark models, MIDI, WebGPU, and the measured audio latency.
- **Check again when an activity runs.** An activity declares what it needs (for example `mic`, `midi` or `model:whisper-small`) and an `alternative` (another exercise type that covers the same node, or "postpone"). If a requirement is missing when the activity starts (permission revoked, model deleted, device unplugged), offer the alternative or postpone it. **Never** record that as a failed attempt.

### 10.1 Audio out and music

- **Playback:**
  - Tone.js Transport for all scheduling, following the "A Tale of Two Clocks" approach: schedule on the audio clock, never with `setTimeout`.
  - `smplr` sampled instruments, using self-hosted samples; the licenses are in Section 3.
  - A metronome and drones.
- **Ear training:** generated with `tonal`, covering intervals, chords, progressions, scales and rhythms in tonal context. OpenEar (MIT) is a good design reference.
- **Notation:**
  - `abcjs` for rendering and playback of all AI-written exercises, including tab.
  - `notation_write` uses a VexFlow 5 click-to-place widget, or for advanced users an ABC text editor (CodeMirror) with live preview.
  - `alphaTab` is lazy-loaded only for serious guitar and bass tab.
- **Diagrams and controls:** `svguitar` + `chords-db` for chord diagrams, and an in-house piano keyboard component.

### 10.2 Microphone: pitch, rhythm and play-along

- **Music modes:** call `getUserMedia` with `echoCancellation`, `noiseSuppression` and `autoGainControl` set to `false`. Speech modes keep them on.
- **Monophonic pitch** (singing, tuner, single notes): use `pitchy`, with clarity gating and median filtering against octave errors. Optionally, prototype SwiftF0 (MIT, onnxruntime-web) as an "accurate mode".
- **Rhythm:** our own onset detector in an AudioWorklet, scored against the Transport timeline within `tolerance_ms`.
- **Latency calibration** runs once per device:
  - a speaker-to-mic click test plus a tap-along test;
  - don't trust `outputLatency` alone, because it under-reports;
  - store the offset and apply it to every timing score.
- **Polyphonic input** (chords, strums) can't be detected reliably in real time in the browser.
  - Prefer **MIDI** for keyboard play-along.
  - For guitar strums, score on a *recorded* take, analyzed afterwards with the Basic Pitch ONNX model.
  - Tell the user honestly that this is approximate.
- **Test data:** build a small CC0 regression set of recordings for detector tests. GuitarSet (MIT) can be used for development. MAESTRO (CC BY-NC-SA) may be used on developer machines only and must never be redistributed.

### 10.3 MIDI

- Use WEBMIDI.js for devices and `@tonejs/midi` for files.
- Browser support:
  - Chrome and Edge support Web MIDI.
  - Firefox shows a site-permission add-on prompt; explain it to the user.
  - **Safari has no Web MIDI.** Show a friendly message there and fall back to the mic.
- Scoring covers notes, timing and velocity.

### 10.4 Speech: recognition, voices and pronunciation

- **Speech-to-text, local first:**
  - First choice: Chrome's **on-device** Web Speech recognition, when the `processLocally` / `available()` path reports local support.
  - Otherwise, the default engine is transformers.js running Whisper (multilingual) or Moonshine streaming models (check each model's license; the legacy non-English Moonshine models are non-commercial).
  - Use WebGPU where available and fall back to WASM.
  - Silero VAD (`@ricky0123/vad-web`) detects the start and end of speech.
  - `sherpa-onnx` WASM is an optional engine for Chinese, Japanese and Korean.
  - **Web Speech recognition is an opt-in fallback only.** Label it clearly: by default Chrome sends the audio to Google and Safari sends it to Apple. Firefox doesn't support it, and it doesn't work in Safari Home-Screen apps.
- **Text-to-speech:**
  - Use the browser's built-in voices, but **only voices with `localService === true` by default**. Remote voices send text to a cloud service, so offer them only after the learner consents ("This voice is processed online by Microsoft/Google"). List the available voices per language.
  - Neural voices are optional downloads. Kokoro is English-only today. Many neural TTS stacks rely on espeak-ng, which is **GPL**, so never bundle it. A GPL component may only be offered as a separate opt-in download that the user installs, following Echogarden's pattern.
  - Watch Moonshine TTS, which is MIT and uses ipa-dict instead of espeak.
- **Pronunciation feedback** comes in tiers. Be honest about its limits.
  1. Compare the transcript with the target phrase, plus pause and timing analysis. This tier is always available.
  2. *(Optional download)* A wav2vec2 phoneme recognizer in ONNX through transformers.js, aligned against reference pronunciations from CMUdict (BSD-style) or ipa-dict (MIT). It flags "possible issues" on specific sounds.
  3. Mandarin tone checks from the pitch contour (`pitchy`).
  4. *(Opt-in)* A critique from an audio-capable provider model.

  Present the results as **"possible issues to listen for", never as a score.** Open-source phoneme recognizers make errors even on native speech. OpenPronounce (MIT) is the best design reference. Use speechocean762 (CC BY 4.0) only for calibration tests, not bundling.

### 10.5 Code runner and sandbox security

All untrusted code runs here, whether the learner wrote it or the AI generated it. **The server never executes generated code** (DECISIONS D12).

- **Sandbox origin:** a separate origin, `http://127.0.0.1:5318`, next to the app on `127.0.0.1:5317`. LAN and phone access are deferred; when they arrive, the sandbox needs its own host and certificate on the LAN address, not `127.0.0.1`.
  - It serves **static files only**: runner pages and the self-hosted runtimes. It has no API.
  - **Full CSP** on the runner documents and workers: `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; form-action 'none'; frame-ancestors http://127.0.0.1:5317; base-uri 'none'`. `connect-src 'self'` allows only the sandbox's own static runtime files; nothing on it accepts writes.
  - **The iframe:** `sandbox="allow-scripts"` plus `allow-same-origin` (safe only because the frame is cross-origin to the app). Add `allow="cross-origin-isolated"` only in isolated mode. No `allow-forms`, `allow-popups` or `allow-top-navigation`.
  - **Messages:** `postMessage` only, both ways, with an exact `targetOrigin`. The app checks `event.origin` and validates every message against a Zod schema (for example `{type:"run", id, language, files, tests, limits}` → `{type:"result", id, stdout, stderr, tests[], timedOut, truncated}`). **No tokens, profile data or app state ever enter the sandbox.**
  - **The sandbox origin's storage** (IndexedDB, used for caching Pyodide) holds runtime files only, and can be cleared from Settings.
- **Execution:**
  - Run code inside Web Workers, with **a fresh worker per run** (terminated afterwards) and a pre-warmed spare worker to swap in.
  - **Limits per run:** wall time (default 5 s; 30 s for data tasks), output (stdout and stderr capped at 64 KB each, then truncated), memory (QuickJS memory limit; Pyodide is checked by heap size and killed on overflow), recursion and stack (QuickJS stack limit).
  - **JavaScript for grading** runs in `quickjs-emscripten`: memory limit, deadline interrupt, stack limit and no host access. Native-Worker JS is used only for "try it" playgrounds, never to grade.
  - **Python:** Pyodide's `js` module gives access to the worker's globals. Run it in a worker that has no app data and a CSP-limited network, and delete or replace the `js` and `pyodide.http` modules for grading runs.
- **Cross-origin isolation:**
  - Don't enable COOP/COEP app-wide. Safari lacks COEP `credentialless`, and `require-corp` breaks embeds.
  - Offer an optional "isolated mode". Use Pyodide's interrupt buffer only when `crossOriginIsolated` is true; otherwise rely on terminating the worker.
- **API protection on the app origin:**
  - Require a per-session token header on all API calls.
  - Validate the `Origin` and `Host` headers to block DNS rebinding.
  - Never enable CORS for the sandbox origin.
- **The verification queue** (spec/04 §4.7):
  - When content contains code, the server queues a verification job.
  - Any open app window picks it up and runs it in a hidden sandbox frame. A job is claimed with a lease of 60 s, renewed while running, and returned to the queue if the window closes.
  - The window runs the reference solution against the tests, then the **mutation check**: deliberately broken solutions must fail (spec/14 §14.5).
  - The results go back to the server as `tool_results`. Until they arrive, the content stays `pending_verification`.
  - **Hidden tests** protect against casual peeking only, because the learner controls the browser. That is acceptable for self-study.
- **Security tests (Phase 4 "Done when"):** from inside the sandbox, every one of these must fail:
  - `fetch` to the app API and to the internet;
  - an image or font loaded from another origin;
  - form submission and top navigation;
  - reading the app's cookies or storage;
  - a forged `postMessage` from another origin.

  Infinite loops, huge allocations and output floods must be stopped by the limits, and a fresh worker must be clean after each run.
- **Languages:**
  - **Python:** Pyodide in module workers, graded with stdlib `unittest` that emits JSON. alexmojaki's pyodide-worker-runner (MIT) has useful patterns.
  - **JavaScript and TypeScript:** run in a Worker, with TS stripped through `sucrase` or `ts-blank-space`.
  - **HTML and CSS:** a live preview in a sandboxed iframe on the sandbox origin.
  - **SQL:** `sql.js`, with PGlite optional for Postgres-specific lessons.
- **Later languages** (from Phase 5 or later), each verified before adoption:
  - PHP: seanmorris php-wasm (Apache-2.0).
  - Go: Yaegi.
  - Java: TeaVM-javac (Apache-2.0).
  - R: webR, which is GPL, so offer it only as a separate download.
- **Optional local Docker runner** (Phase 6) for other languages such as Rust, C++ and Java.
  - It is off by default and clearly warned about.
  - It runs `docker run --network none --read-only --cap-drop ALL --security-opt no-new-privileges --user 65534 --pids-limit 128` with CPU, memory and time limits, a tmpfs work folder, no host mounts, and a host-side kill timer, on the Codapi model (Apache-2.0).
  - Exercism's test-runner images (AGPL) may be used only as unmodified, separate containers.
  - Skip Judge0 (GPL-3.0) and Piston (needs privileged containers).
- **Editor:** CodeMirror 6, which works on mobile. LiveCodes (MIT) and futurecoder (MIT) are good references for in-browser course runners.

### 10.6 Camera (experimental)

- MediaPipe hand and pose landmarkers drive pluggable **pose rules**.
  - Rules are **coarse 2D-angle heuristics** that first check the needed landmarks are visible with good confidence. If they aren't, ask the user to adjust the camera rather than guessing.
  - Implement at least three: seated posture, piano hand curvature, and guitar fretting-hand wrist angle.
  - No open-source instrument-posture assessor exists, and research shows the instrument hides key landmarks, so always label results as approximate.
- Optionally, send a single snapshot to a vision model for qualitative feedback.

### 10.7 Canvas and handwriting

- **Canvas:** Pointer Events + `perfect-freehand`. Capture x, y, time and pressure for every point.
- **Stroke-order practice:**
  - Use Hanzi Writer's quiz mode, with `hanzi-writer-data` for Chinese and AnimCJK-derived data for Japanese kanji and kana.
  - KanjiVG (CC BY-SA 3.0) is optional; converted files stay share-alike.
- **Korean Hangul:** no adequate open stroke data exists, so author our own stroke data for the 40 basic letters.
- **Licenses:** keep stroke data in separate folders with their license files (Section 12).

### 10.8 Uploads and diagrams

- **Uploads:** images and screenshots, critiqued by a vision-capable model against a rubric. This drives software skills, for example "Do this edit in GIMP and upload the result", and art or design work.
  - **Limits:** 15 MB per file, PNG, JPEG and WebP only. Re-encode to strip metadata and SVG content before storing.
  - **Passing images through the Claude Code adapter:** check in Phase 5 how to do this. Candidates are stream-json input with image content blocks, or allowing only the `Read` tool limited to the call's temp folder. Record the chosen method.
  - **Audio and video uploads** aren't sent to the model as media. They are analyzed locally (transcript, pitch, timing), and only those results are graded.
- **Diagrams and math:** Mermaid, KaTeX and SVG, all through the safe renderers in spec/12 §12.4.

### 10.9 When a sensor can't tell: the `ungradable` outcome

When noisy audio, missing landmarks, an unreadable upload or a failed transcription gives no trustworthy evidence, the grader returns `ungradable` with a reason. The app then:
1. shows the reason and a fix ("move the camera so both hands are visible");
2. offers a retry or the activity's alternative;
3. records an `ungradable` receipt that **never lowers mastery and never changes the schedule**.

Measurement failure is never treated as learner failure.

