> **Status (9 Nov 2026):** all eight required corrections and the recommended section-by-section improvements below have already been applied to `spec/00-overview.md` and `runtime-prompts/`. Treat this document as the rationale behind the tech stack and as the checklist for the open checks in the last section.

# Build PACE now; verify a dozen details

**Short answer: you don't need more research before you start building.** Six research areas, covering the AI and MCP layer, assessment, code execution, curriculum content, music and audio, and speech, handwriting and vision, all point to the same stack. As of 9 November 2026, about fifty projects are worth adopting. Most are libraries the spec already names, plus a few newer or better ones. A longer list of apps is worth studying but not copying. The skip list is driven mostly by licenses that would break PACE's MIT promise. You do need to do one thing before Phase 0, and it is editing, not research. **spec/00-overview.md needs eight corrections.** Today the spec asks for a Node version that the current spaced-repetition library won't install on (§3). It names an MCP package that now gets maintenance fixes only (§3, §11). It asks for a "VARK-style" questionnaire, which VARK's owner forbids in apps (§2, §7.2). And its default speech recognition sends audio to Google or Apple, even though the spec promises on-device processing (§10, §12). About a dozen narrow checks remain open. They are license confirmations for optional data packs, plus five hands-on prototypes: phone speech recognition, pitch detection, audio latency, code-runner isolation, and MCP client compatibility. Each has a safe fallback, so each can be handled during the build phase it affects instead of holding up the start. **One warning:** the music research turned up a cluster of unlicensed "ear training" repos with suspiciously inflated star counts. None of them may be cloned or installed.

## About fifty adoptions cover every layer of the stack

**Most of the spec's original choices hold up.** Tone.js, abcjs, pitchy, Pyodide, sql.js, ts-fsrs, MediaPipe Tasks Vision, Drizzle and the Vercel AI SDK all came back as **Adopt**: actively maintained and permissively licensed. What changed is versions.

- **AI SDK 7** (Apache-2.0) is the current line and requires **Node 22 or later** ([npm: ai](https://www.npmjs.com/package/ai)).
- **ts-fsrs 6.0.0** (28 October 2026) makes the newer FSRS-7 model the default and **requires Node 24** ([npm: ts-fsrs](https://www.npmjs.com/package/ts-fsrs)).
- The official MCP TypeScript SDK split into **v2 packages** (`@modelcontextprotocol/server`, with Hono, Express and Fastify adapters). The single `@modelcontextprotocol/sdk` package the spec names now gets only maintenance fixes ([typescript-sdk README](https://github.com/modelcontextprotocol/typescript-sdk)).

The FSRS upgrade is worth having. On a benchmark of about 727 million Anki reviews, FSRS-7's log loss is **0.3401**, against 0.3460 for FSRS-6 and 0.4694 for Duolingo's half-life regression. It is also the only version designed to model same-day reviews, which PACE's in-lesson retrieval checks produce ([srs-benchmark](https://github.com/open-spaced-repetition/srs-benchmark)).

The research also found strong projects the spec never names:

- **smplr** plays realistic sampled instruments. Its default piano, the Splendid Grand, is public domain ([smplr](https://github.com/danigb/smplr); [smpldsnds samples](https://github.com/smpldsnds)).
- **tonal** is an MIT TypeScript theory library. It can generate ear-training items and also check AI-written theory facts ([tonal](https://github.com/tonaljs/tonal)).
- **QuickJS-emscripten** runs JavaScript with hard memory and time caps and no host access by default ([quickjs-emscripten](https://github.com/justjake/quickjs-emscripten)).
- **transformers.js** with **Silero VAD** gives on-device speech recognition ([transformers.js](https://github.com/huggingface/transformers.js); [vad](https://github.com/ricky0123/vad)).
- **Hanzi Writer** animates stroke order and quizzes the learner stroke by stroke ([hanzi-writer](https://github.com/chanind/hanzi-writer)).
- **Exercism's problem-specifications** is an MIT bank of language-neutral exercises with canonical test data. It maps directly onto the `tests` field in §8.1 ([problem-specifications](https://github.com/exercism/problem-specifications)).

One choice in the spec should be settled now: **CodeMirror 6, not Monaco.** Monaco's own FAQ says it is not supported in mobile browsers, and Replit measured it at about **5 MB gzipped** ([monaco-editor](https://github.com/microsoft/monaco-editor); [Replit](https://blog.repl.it/codemirror)). CodeMirror's GitHub repos were archived on 15 April 2026, but only because development moved to a self-hosted forge, not because the project was abandoned ([codemirror/dev](https://github.com/codemirror/dev)).

| Layer (spec §) | Adopt as core | Adopt as optional or lazy-loaded |
|---|---|---|
| Runtime and data (§3, §5) | Node 24 LTS; `better-sqlite3` 13 with Drizzle 0.45 and drizzle-kit; `vite-plugin-pwa` 2 | Built-in `node:sqlite`, once it leaves release-candidate status |
| AI providers (§3, §4.1, §6.3) | AI SDK 7 (`ai` plus `@ai-sdk/openai`, `/anthropic`, `/google`, `/openai-compatible`) behind PACE's own `ProviderAdapter`; Zod 4; a price snapshot from models.dev bundled at build time | `ollama-ai-provider-v2`; `@pydantic/genai-prices` as an alternative price source |
| MCP (§3, §11) | `@modelcontextprotocol/server` v2 plus `@modelcontextprotocol/hono`; MCP Inspector (dev only) | `@modelcontextprotocol/ext-apps` for inline widgets in chat; a `.mcpb` bundle via `@anthropic-ai/mcpb` |
| Evals (§14) | A Vitest eval project that calls the real Task Registry, plus `autoevals` | promptfoo for red-team tutor tests, with telemetry off |
| Secrets and HTTPS (§12) | `@napi-rs/keyring` (keytar is archived); mkcert as an external tool | Tailscale Serve and Funnel, cloudflared, ngrok (documented in setup docs, not bundled) |
| Spaced repetition (§9.8) | `ts-fsrs` 6 (`DefaultScheduler`); `@open-spaced-repetition/binding` for the optimizer, run in the server | — |
| Code (§3, §10) | Pyodide 314.x in module Workers; QuickJS-emscripten plus native Workers for JS; sucrase (or ts-blank-space) for TS; sql.js; CodeMirror 6 with `@uiw/react-codemirror`; the patterns from pyodide-worker-runner | PGlite; the TypeScript language service; xterm.js; ruby.wasm, seanmorris php-wasm, teavm-javac, Yaegi, wasmoon; a Codapi-style local Docker runner |
| Coding content (§9.4, §14) | Exercism problem-specifications and the MIT language tracks; sql-mysteries; HumanEval (MIT) and MBPP (CC BY 4.0) as eval sets | Selected futurecoder content; the Chinook sample DB once its license is confirmed |
| Music (§3, §10) | Tone.js 15; smplr with the Splendid Grand (public domain), FluidR3_GM (CC BY 3.0) and VCSL (CC0) samples; tonal; abcjs; VexFlow 5 for click-to-place note entry; svguitar plus chords-db; pitchy; WEBMIDI.js plus `@tonejs/midi` | alphaTab (MPL-2.0, used unmodified); SwiftF0 and Basic Pitch via onnxruntime-web; SpessaSynth; wavesurfer.js |
| Speech (§3, §10) | transformers.js and onnxruntime-web; `@ricky0123/vad-web`; Web Speech `speechSynthesis` as the default TTS; CMUdict; ipa-dict | Moonshine streaming STT; sherpa-onnx for Japanese, Chinese and Korean; Kokoro English voices (with a non-GPL phonemizer); whisper.cpp in the server |
| Handwriting, canvas, vision (§10) | Hanzi Writer plus hanzi-writer-data; Japanese stroke data derived from AnimCJK; perfect-freehand; MediaPipe Tasks Vision, self-hosted | A KanjiVG pack; Excalidraw for a later whiteboard exercise |
| Curriculum grounding (§9.4, §9.11) | tonal; Exercism; an OSSU sequence summary; MDN links; DigComp 3.0 and O\*NET (both CC BY 4.0); CEFR-J (pending a redistribution check); Open Music Theory v2 (a CC BY-SA pack) | Tatoeba sentences; JMdict via jmdict-simplified; CC-CEDICT; the Waller JLPT lists; an HSK 3.0 JSON list; kaikki.org Wiktionary extracts; wordfreq frequency bands; a Blender Manual pack |

### PACE should build its core pieces itself

Several "use a library?" questions came back **no**, and those answers are settled too.

**Assessment tasks (§7.2):** build them natively in React. jsPsych is MIT and mature, but no permissively licensed project implements PACE's battery. Paired associates, symbol matching and matrix reasoning are all missing. PACE's measures also don't need lab-grade timing: most browser packages already get response-time precision under 10 ms ([Bridges et al. 2020](https://peerj.com/articles/9414)). Use jsPsych and its contrib plugins as reference code.

**Matrix puzzles and word bank (§7.3):** the procedural generator in §7.3 is required, not just convenient. Every normed matrix-reasoning bank is off limits for an MIT app:

- MaRs-IB is non-commercial only ([UCL Discovery](https://discovery.ucl.ac.uk/id/eprint/10085176)).
- ICAR moved to an academic-only license ([TU Dortmund](https://sms.statistik.tu-dortmund.de/en/research/projects/completed-research-projects/international-cognitive-ability-resource-icar/)).
- The Sandia matrices have no license at all ([sandialabs/Matrices](https://github.com/sandialabs/Matrices)).

**Placement (§9.3):** full adaptive testing based on item response theory (IRT) won't help. jsCAT, the only maintained JavaScript library for it, assumes item parameters calibrated on a population of test-takers ([jsCAT](https://github.com/yeatmanlab/jsCAT)). PACE generates a fresh item bank for each user, so nothing exists to calibrate from. Keep the staircase. If you want a principled "level ± uncertainty", add a roughly 50-line Bayesian ability estimate over the difficulty bands (EAP-on-bands).

**Mastery (§9.7):** keep the rule-based gate. Deep knowledge-tracing models need large multi-learner datasets. OATutor's small MIT Bayesian knowledge-tracing update can optionally supply a per-objective mastery probability for ordering practice ([OATutor](https://github.com/CAHLR/OATutor)).

**Learner memory (§5, §7.8):** keep the structured SQLite profile. None of the memory libraries models typed traits with evidence and confidence, and each brings extra infrastructure:

- Honcho's server is AGPL-3.0 ([honcho](https://github.com/plastic-labs/honcho)).
- Zep Community Edition is deprecated ([Zep notice](https://help.getzep.com/ce-deprecation-notice)).
- Mem0 needs embeddings.

**Smaller in-house pieces:** the code-grading harness, the onset detector, latency calibration (about 200 lines) and the piano keyboard component. No adequate permissively licensed version of any of these exists.

## Licenses, not code quality, drive most of the skip list

Most rejected projects are perfectly good software. They are skipped because bundling them would make PACE's distribution subject to GPL, non-commercial or proprietary terms.

**Copyleft (GPL or AGPL) code would force the whole app off MIT:**

- Judge0, for code execution ([judge0](https://github.com/judge0/judge0))
- WebAudioFont ([webaudiofont](https://github.com/surikov/webaudiofont)), Essentia.js ([essentia.js](https://github.com/MTG/essentia.js)), aubio, pitchfinder, Strudel and ChordSheetJS
- The H5P PHP core and Lumi's Node server ([h5p-php-library](https://github.com/h5p/h5p-php-library))
- The Piper TTS engine, which moved to `piper1-gpl` ([piper1-gpl](https://github.com/OHF-Voice/piper1-gpl))
- HanziLookupJS and Allosaurus
- tutor-gpt ([tutor-gpt](https://github.com/plastic-labs/tutor-gpt))

**A subtler trap:** the npm `phonemizer` package is labeled Apache-2.0, but it wraps eSpeak NG, which is GPL-3.0 ([phonemizer](https://www.npmjs.com/package/phonemizer); [espeak-ng](https://github.com/espeak-ng/espeak-ng)). Kokoro's browser package depends on it. Treat it as GPL. Copy Echogarden's approach: GPL parts are never bundled and are downloaded only when the user opts in ([Echogarden](https://github.com/echogarden-project/echogarden)).

**Non-commercial terms clash with MIT,** because MIT lets anyone resell a fork:

- MaRs-IB, the LEVANTE tasks and the Niv Lab demos
- SUBTLEX-US
- CS50 ([CS50 license](https://cs50.harvard.edu/x/2025/license/)), The Odin Project ([Odin FAQ](https://theodinproject.com/faq)) and Project Euler ([Project Euler](https://projecteuler.net/copyright))
- Most of the Kelly word lists
- The MAESTRO piano dataset, which is fine on a developer's machine but must never be committed

**No license at all means all rights reserved:**

- Mr. Ranedeer AI Tutor (about 29.5k stars) — reuse its ideas but never its text ([Mr. Ranedeer](https://github.com/JushBJJ/Mr.-Ranedeer-AI-Tutor))
- Learn (Almost) Anything, the closest functional analog to PACE ([learn-almost-anything](https://github.com/legostin/learn-almost-anything))
- AllKaraoke and jest-lite

**Proprietary or gated terms rule out the rest:**

- WebContainers needs a license for for-profit production use ([webcontainers.io](https://webcontainers.io/enterprise)).
- CheerpJ needs a license for commercial use.
- tldraw needs a license key in production ([tldraw LICENSE](https://github.com/tldraw/tldraw/blob/main/LICENSE.md)).
- VARK cannot be put in apps ([VARK copyright](https://vark-learn.com/copyright-information/)).
- roadmap.sh forbids redistribution and has declined scraping requests ([roadmap.sh](https://roadmap.sh/about)).
- ABRSM forbids reproducing its syllabus lists ([ABRSM syllabus](https://caswells-strings.co.uk/wp-content/uploads/2025/07/ABRSM-Piano-syllabus-2025-2026.pdf)).
- Cambridge's English Vocabulary Profile cannot be reproduced without permission ([Cambridge terms](https://www.cambridge.org/ereviews/terms-use)).

A smaller group fails on **maintenance or direction**:

- LlamaIndex.TS and keytar are archived.
- token.js and instructor-js are stale.
- FastMCP supports only the pre-2026 MCP spec ([fastmcp](https://github.com/punkpeye/fastmcp)).
- soundfont-player is archived, teoria has been dead since 2019, and Magenta.js hasn't published since 2021.
- Piston's free public API closed on 15 February 2026, and self-hosting it needs privileged Docker ([Piston](https://github.com/engineer-man/piston)).

**Some useful data is share-alike or needs attribution, and it can still be used.** The answer is a **"grounding pack"** design. Pack data lives outside the MIT code and downloads only if the user wants it. Each pack carries its own license file and a manifest (source, license, attribution text, version), and the app shows the attributions on a Credits screen. This covers:

- JMdict (CC BY-SA 4.0). It also requires an acknowledgement on every screen that shows its data ([EDRDG](https://www.edrdg.org/edrdg/license.html)).
- KanjiVG and CC-CEDICT (both CC BY-SA).
- Open Music Theory v2 (CC BY-SA 4.0) ([OMT](https://viva.pressbooks.pub/openmusictheory/)).
- Tatoeba sentences, which are CC BY 2.0 FR, with a CC0 subset ([Tatoeba](https://tatoeba.org/ca/downloads)).
- The Arphic-licensed Chinese stroke data ([hanzi-writer-data](https://github.com/chanind/hanzi-writer-data)).

The **CEFR descriptors** follow the same logic. The Council of Europe allows extracts of only about 500 words, for non-commercial use ([CoE](https://rm.coe.int/168073ff31)). So PACE should store level codes and scale names, write its own paraphrased "I can…" statements, and link to coe.int, rather than bundle the descriptor bank.

### Study these projects, but don't copy their code

The tutor prior art agrees on one method that PACE's runtime prompts cover only partly:

1. A graded hint ladder.
2. Asking the learner to explain their reasoning before confirming an answer.
3. Short prompts about the learner's own thinking (confidence, planning, reflection).
4. Grounding in worked solutions the author has already written.
5. A firm rule against leaking answers.

**Khan Academy** made "don't give the answer before the student submits" one of its earliest guardrails and tracks it as a metric ([Khan Academy](https://blog.khanacademy.org/built-in-the-open-how-pilot-districts-shaped-the-reimagined-khan-academy/); [Khan Academy](https://blog.khanacademy.org/how-we-built-ai-tutoring-tools)). Adding symbolic-math tools improved its accuracy ([Khan Academy](https://blog.khanacademy.org/khanmigo-math-computation-and-tutoring-updates/)). Critics describe OpenAI's study mode as "one toggle away" from direct answers ([Maginative](https://www.maginative.com/article/openai-launches-study-mode-for-chatgpt/)). That is the argument for enforcing the no-leak rule **in code, not just in the prompt**. Google's tutoring-pedagogy paper names five principles to evaluate against: active learning, managing cognitive load, adapting to the learner, curiosity, and metacognition ([arXiv 2412.16429](https://arxiv.org/abs/2412.16429)).

Specific projects worth studying:

- **DeepTutor** (Apache-2.0, Python): a hard mastery gate and a cost estimate shown before the learner approves a plan ([DeepTutor](https://github.com/HKUDS/DeepTutor)).
- **OpenMAIC** (TypeScript, but it needs Postgres): server-side generation that survives restarts, and a security-hardening history worth reading ([OpenMAIC](https://github.com/THU-MAIC/OpenMAIC)).
- **Oppia:** answer groups keyed to specific misconceptions ([Oppia docs](https://oppia-lesson-creator-documentation.readthedocs.io/en/latest/creators/lesson-design-tools.html)).
- **futurecoder** (MIT): a Pyodide Python course with step checks, Parsons problems and better tracebacks ([futurecoder](https://github.com/alexmojaki/futurecoder)).
- **OpenEar:** ear training in a functional, in-key context ([open-ear](https://github.com/ShacharHarshuv/open-ear)).
- **LiveCodes:** a self-hostable playground for 90+ languages ([livecodes](https://github.com/live-codes/livecodes)).
- **OpenPronounce:** honest calibration numbers. Its phoneme-level flags agree with human raters on only about **one flagged word in five** ([OpenPronounce](https://github.com/Halleck45/OpenPronounce)). That is why PACE's pronunciation feedback should say "possible issues to listen for", not show a score.

> **Warning: check who is behind a repository.** The music research found several new repositories with no license, near-identical star counts and search-friendly descriptions. Nothing is claimed about any one of them, and none is named here, but PACE needs nothing they offer. Never clone, install, copy from or depend on an unlicensed or newly created repository of that kind. Install only packages named in the spec or recorded in `docs/DECISIONS.md`.

## Where the notes disagree, primary sources settle it

The six notes disagree in a handful of places. **The freeCodeCamp curriculum license is the one that matters.**

- The code-execution note says the curriculum is **not openly licensed**. It quotes the upstream README.
- The curriculum note calls it **CC BY-SA 4.0**. It relies on a forum thread, a 2019 analysis and old forks, and says it never read the license file directly.

I re-checked the upstream README on 9 November 2026. It says the software is BSD-3-Clause and that "the learning resources in the `/curriculum` directory … are copyright © 2014 freeCodeCamp.org", with no Creative Commons grant ([freeCodeCamp README](https://github.com/freeCodeCamp/freeCodeCamp)). The CC BY-SA wording is historical; the 2018 forum thread explained a choice that the current README no longer carries ([freeCodeCamp forum](https://www.freecodecamp.org/forum/t/freecodecamps-licensing-justification/175962)). **Treat the curriculum as all rights reserved.** In practice both notes already reached the same verdict: reference only. Use the certification order as inspiration for the web-development ladder, link out to freeCodeCamp, and never bundle challenge text.

| Topic | One note says | Another note or source says | Resolution |
|---|---|---|---|
| freeCodeCamp curriculum | All rights reserved (code-execution note, from the upstream README) | CC BY-SA 4.0 (curriculum note, from secondary sources) | **The upstream README wins.** All rights reserved. Reference only; link out. |
| OpenMAIC license | MIT on GitHub, but AGPL on aggregators and a Gitee mirror (curriculum note) | Its README says it was relicensed to MIT in v0.3.0 on 2026-06-28 (AI/MCP note) | **MIT at HEAD; older copies are AGPL.** Look only at code after v0.3.0. It is reference only either way ([OpenMAIC](https://github.com/THU-MAIC/OpenMAIC)). |
| wordfreq | Reference only; data is CC BY-SA 4.0 (assessment note) | Adopt as a frozen export once the license is confirmed (curriculum note) | **The license is confirmed:** the README states CC BY-SA 4.0 and requires credit to SUBTLEX ([wordfreq](https://github.com/rspeer/wordfreq)). Never put it in the MIT assessment word bank. It is fine as an optional, separately licensed frequency-band pack for language courses. |
| KanjiVG | Adopt as a pack (curriculum note) | Reference or optional; prefer AnimCJK-derived data (speech note) | **AnimCJK-derived data is the default** because it plugs straight into Hanzi Writer ([AnimCJK](https://github.com/parsimonhi/animCJK)). KanjiVG (CC BY-SA 3.0) becomes an optional pack. |
| ChatGPT MCP access | Full MCP officially only on Business and Enterprise/Edu; Pro is read/fetch only ([OpenAI Help](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt)) | Community posts say Plus and Pro work in developer mode ([OpenAI forum](https://community.openai.com/t/mcp-server-tools-now-in-chatgpt-developer-mode/1357233)) | **Unresolved.** Write the in-app copy to match the official wording and re-test in Phase 6. |
| Moonshine languages | The README lists ten streaming STT languages under MIT ([Moonshine LICENSE](https://github.com/moonshine-ai/moonshine/blob/main/LICENSE)) | A 2026 blog calls it English-only | **The primary README wins.** But the npm JS package (July 2025) predates the multilingual models, so prototype before relying on them. |
| GuitarSet license | MIT on GitHub and mirdata ([GuitarSet](https://github.com/marl/GuitarSet)) | The researcher recalls CC BY 4.0 on Zenodo (unverified) | **Both are permissive** for local testing. Check before committing any derived fixtures. |
| AI SDK 7 and FSRS-7 status | "Public beta" (one outlet); "unreleased" (an Anki forum post in June) | npm `latest` is 7.x; ts-fsrs 6 ships FSRS-7 as the default ([ts-fsrs releases](https://github.com/open-spaced-repetition/ts-fsrs/releases)) | **A timeline difference, not a real conflict.** Both are released. Pin exact versions. |
| License-label mismatches | pitchy (MIT on npm vs 0BSD in the repo); jsCAT (MIT vs ISC); codapi-js (MIT vs Apache) | ml5 (MIT on npm vs a custom code-of-conduct license in the repo); phonemizer (Apache label on GPL code) | **The first three are harmless** because every option is permissive. For ml5 and phonemizer, follow the stricter license that actually applies: skip ml5, and never bundle phonemizer. |
| Still unresolved, but harmless | Kelly lists (CC BY-SA vs CC BY-NC-SA); OpenStax Python (NC-SA vs BY); MultiPL-E (BSD with an ML-training restriction vs MIT) | — | All three are reference-only or eval-only, so no decision depends on them. |

## Eight spec corrections must land before Phase 0

These eight edits fix places where the current spec would break the build, break a license, or contradict its own privacy promise. They are text edits and need no research.

| # | Spec section | Current text | Change to make | Why |
|---|---|---|---|---|
| 1 | §3 (stack table, `apps/server` row) | "Node 20+" | Node 24 LTS minimum (`engines: ">=24"`); run CI on Node 24 and 26 | ts-fsrs 6 and its optimizer binding require Node 24 or later ([npm: ts-fsrs](https://www.npmjs.com/package/ts-fsrs)). AI SDK 7 and better-sqlite3 13 require Node 22 or later ([npm: better-sqlite3](https://www.npmjs.com/package/better-sqlite3)). Node 20 is past end of life ([Wikipedia: Node.js](https://en.wikipedia.org/wiki/Node.js)). |
| 2 | §3 (`apps/mcp` row), §11 | `@modelcontextprotocol/sdk` | `@modelcontextprotocol/server` v2 plus `@modelcontextprotocol/hono`; register tools with `registerTool`, using the same Zod schemas; serve Streamable HTTP in **stateless JSON-response mode**; don't use sampling, elicitation or roots | v1 now gets maintenance fixes only. The 2026-07-28 MCP spec removed the session handshake and deprecated sampling and roots ([MCP blog](https://blog.modelcontextprotocol.io/posts/2026-07-28/)). |
| 3 | §2; §7.2 block 2 | "a VARK-style questionnaire"; "a 16-item VARK-style questionnaire" | "8–12 original modality-preference items written for PACE". Optionally add public-domain IPIP items. No VARK name, items or paraphrases, and no Grit, MSLQ or MAI text | VARK forbids electronic replication, modification and use in apps, and "VARK" is a trademark ([VARK](https://vark-learn.com/copyright-information/)). IPIP is public domain ([IPIP](https://ipip.ori.org/)). Grit can't be widely distributed ([Duckworth](https://www.angeladuckworth.com/measures)). |
| 4 | §7.3 | Silent on where content comes from | Don't bundle third-party matrix items (MaRs-IB, ICAR, Sandia, Raven's). Write the word bank as an original list, using SUBTLEX or wordfreq norms only as offline selection aids. Generate glyphs procedurally (not from Omniglot, which contains real scripts). Record all sources in `docs/CONTENT_SOURCES.md` | All the normed banks are non-commercial, academic-only or unlicensed. SUBTLEX is CC BY-NC-ND ([LexOPS](https://rdrr.io/github/JackEdTaylor/LexOPS/f/inst/extdata/data-licenses/SUBTLEX-US-LICENSE.md)). |
| 5 | §3 (Speech row); §10 (Microphone); §12 | "Web Speech API (TTS and STT where supported)" | Use tiered, local-first STT: Chrome's on-device recognition when `processLocally` is available, then transformers.js (Whisper or Moonshine) with Silero VAD, with sherpa-onnx for Japanese, Chinese and Korean. Cloud Web Speech and provider STT become **opt-in**, with a "what is sent" notice. Keep `speechSynthesis` as the default TTS | Chrome's default recognition streams audio to Google. Safari routes audio to Apple and doesn't offer recognition in Home Screen web apps at all ([Chromium thread](https://groups.google.com/a/chromium.org/g/chrome-ai-dev-preview-discuss/c/Rlyc2uAsFCY); [testmuai](https://www.testmuai.com/learning-hub/speech-recognition-api-browser-support/)). |
| 6 | §16 (and §10 "check and honor their licenses") | No license policy | Add `THIRD_PARTY_NOTICES.md` (generated with `pnpm licenses list`), a `LICENSES/` folder, and this rule: **no GPL, AGPL, non-commercial or unlicensed artifacts in the repo or build output**; copyleft data (Arphic, LGPL, CC BY-SA) lives in separate folders with its license texts; GPL components are fetched only after the user opts in | MIT, BSD, Apache and MPL notice duties all apply to bundled browser code. Arphic and LGPL stroke data is manageable only if kept separate ([makemeahanzi COPYING](https://github.com/skishore/makemeahanzi/blob/master/COPYING)). |
| 7 | §11; §2 (honest UI) | "ChatGPT connectors and claude.ai custom connectors…"; "Gemini CLI"; "cloudflared or ngrok" | Tell users the real limits: claude.ai Free allows **one** custom connector ([Claude support](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)); ChatGPT write tools are officially limited to Business and Enterprise/Edu; Gemini consumer tiers moved to the **Antigravity CLI** on 2026-06-18 ([gemini-cli #27274](https://github.com/google-gemini/gemini-cli/discussions/27274)); Cloudflare quick tunnels **don't support SSE** ([Cloudflare](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/)) | PACE's MCP mode needs write tools, so ChatGPT Plus and Pro users may not be able to complete it. The spec promises honesty about subscriptions. |
| 8 | §0 (working rule 5) | "Check current docs before each integration" | Add: "Install only packages named in this spec or recorded in `docs/DECISIONS.md`. Never clone or install unlicensed or star-inflated repos" (see the warning above) | Prevents the lure-repo risk and quiet license drift. |

### Recommended improvements, section by section

These edits make the build better rather than fixing errors. The agent can apply them in the phase where each section is built.

- **§3 AI row, §4.1 and §6.3:** call `generateText` with `Output.object` for tasks and `streamText` with tools for the tutor. Keep PACE's own retry-with-Zod-errors loop, so API mode and MCP mode behave the same. Add a lenient JSON pre-parse step for local models. Ship a **bundled, dated price snapshot** with a dev-only `pnpm prices:update` command, and never fetch prices live ([models.dev](https://github.com/anomalyco/models.dev)).
- **§3 code-runner row and §10:** use the code stack in the table above. Run all untrusted code on a **separate loopback origin**, for example `127.0.0.1:5318`, inside Workers. Give that origin a CSP that blocks network access. Enforce timeouts with `worker.terminate()` and a warm spare worker, and don't make the whole app cross-origin isolated, because Safari lacks COEP `credentialless` ([caniuse](https://caniuse.com/mdn-http_headers_cross-origin-embedder-policy_credentialless)). Never pair `allow-scripts` with `allow-same-origin` on a same-origin frame ([web.dev](https://web.dev/articles/sandboxed-iframes?authuser=8)). Treat hidden tests as protection against casual peeking, not as security. The optional Docker runner uses `--network none`, a read-only root filesystem, dropped capabilities and a host-side kill timer.
- **§8.1:** extend the exercise schema with these fields:
  - `hint_ladder` (nudge, concept hint, partial step, worked solution)
  - a hidden `solution`
  - `distractor_misconceptions`
  - Oppia-style `answer_groups` with `solicit_explanation`
  - `tests.kind` (unittest, expect, dom, sql_result, stdout) plus `datasets` for SQL variants
  - consider adding `image_label` and `gap_match` exercise types
- **§8.2:** add these to the capabilities object:
  - the STT engines available
  - TTS voices per language
  - the pronunciation tier
  - the handwriting scripts supported
  - the code runtimes that are installed
- **§9.3 and §9.7:** optionally add the EAP-on-bands placement estimate with a stopping rule based on its uncertainty, and an OATutor-style mastery probability for ordering practice. The rule-based gate stays authoritative.
- **§9.8:** pin an exact ts-fsrs 6 version and write against `DefaultScheduler`, not the deprecated `fsrs()`. Seed scheduling from the retention trait through desired retention, not by editing weights. Run the optimizer in the server through the binding ([binding](https://www.npmjs.com/package/@open-spaced-repetition/binding)).
- **§9.9 and §5:** add a **code-level answer-leak filter** on the tutor's streamed replies for graded items with short canonical answers, logged as a `leak_blocked` event. Add a `check_answer` or `compute` tool. Add an optional fast `tutor.plan` step that settles the tutor's next move before it replies. Add a capped `tutor_notes` table for notes the learner can see.
- **§9.4 and §9.11:** add grounding packs with license manifests and a Credits screen. Paraphrase CEFR descriptors and link to the original. Describe graded music syllabi in PACE's own words. Seed the link allowlist with coe.int, cefr-j.org, edrdg.org, tatoeba.org, the Open Music Theory site, docs.blender.org, docs.gimp.org, developer.mozilla.org, learn.microsoft.com, abrsm.org, rcmusic.com, exercism.org and onetonline.org. Add verification hooks against tonal, Exercism canonical data and the lexicon packs.
- **§3 audio row and §10:** use the music stack in the table above. Schedule everything on the AudioContext clock ([web.dev](https://web.dev/articles/audio-scheduling)). Detect onsets in an AudioWorklet. Add a per-device latency calibration (a loopback test plus a tap test), because `outputLatency` under-reports ([jefftk](https://www.jefftk.com/p/browser-audio-latency)). Turn off echo cancellation, noise suppression and AGC in music modes. Label polyphonic scoring of acoustic instruments as approximate and done after the take. Show a fallback because Safari has no Web MIDI ([WebKit bug 107250](https://bugs.webkit.org/show_bug.cgi?id=107250)). Bundle only public-domain, CC0 and CC BY samples.
- **§10 canvas and camera:** use Hanzi Writer with Arphic-licensed Chinese data and AnimCJK-derived Japanese data, and write PACE's own Hangul jamo data. Capture strokes with perfect-freehand, not tldraw. Self-host MediaPipe's WASM and `.task` files. Pose rules use 2D angles from a prescribed camera position and refuse to judge when the instrument hides the hands. VioPose documents how occlusion defeats single-camera pose estimation ([VioPose](https://openaccess.thecvf.com/content/WACV2025/html/Yoo_VioPose_Violin_Performance_4D_Pose_Estimation_by_Hierarchical_Audiovisual_Inference_WACV_2025_paper.html)).
- **§12:** use `@napi-rs/keyring` for API keys. Pin it to Secret Service on Linux, because its silent fallback there doesn't survive a reboot ([keyring-node](https://github.com/Brooooooklyn/keyring-node)), and fall back to an encrypted `0600` key file. Offer Tailscale Serve as a way to reach the app from a phone without installing a certificate authority ([Tailscale](https://tailscale.com/kb/1223/tailscale-funnel)). Validate `Origin` and `Host` headers to block DNS rebinding.
- **§14:** build evals as a Vitest project, with these suites:
  - a persona suite: novice, expert, answer-seeker, distressed and young learner
  - an answer-leak rate, measured with pressure scripts
  - a "mutation check" on generated coding exercises, using Exercism, HumanEval and MBPP
  - a CC0 music fixture set with tonal golden tests
  - speechocean762 (CC BY 4.0) for calibrating pronunciation feedback ([OpenSLR 101](https://www.openslr.org/101))
- **§15:** move the in-browser runners (Python, JS/TS, HTML/CSS, SQL) from Phase 5 into Phase 4, because §9.5 requires code examples to be executed before learners see them. Push the optional languages and the Docker runner to Phase 7.

Four runtime prompts also need edits:

- **`08_unit_builder.md`:** replace "a 2–3 step `hints` ladder" with the full rungs, the hidden solution, and the mapping from each wrong option to its misconception.
- **`10_answer_grader.md`:** give feedback on the learner's stated reasoning when they provide it.
- **`11_tutor.md`:** climb one hint rung at a time, ask for reasoning before confirming an answer, run a leak self-check before sending, and call the new `check_answer` tool.
- **`12_mcp_session_guide.md`:** tell the chat model to reason privately about the learner's state before each move. Never depend on server-initiated sampling.

## Twelve open checks remain, each with a safe fallback

None of these checks needs to happen before Phase 0. Five are hands-on prototypes that no public source can answer. The rest are desk checks of licenses or documentation that take minutes to hours each. Each one gates a single feature or data pack, not the build as a whole.

| Check | Kind | When | Fallback if it fails or stays unresolved |
|---|---|---|---|
| Code-runner isolation: does a separate loopback origin get its own process, and does its CSP block network access, in Chrome, Firefox and Safari? Pyodide 314 cold start on a mid-range phone | Prototype | Start of the phase that ships the runners (Phase 4 if moved) | An opaque-origin `sandbox="allow-scripts"` iframe plus terminate-and-respawn; Python lessons labeled desktop-first |
| Local STT on phones: Whisper vs Moonshine latency, accuracy and download size; WebGPU vs WASM on iPhone and Android | Prototype | Phase 5 | Chrome on-device recognition where available; typed dictation; provider STT as opt-in |
| Pitch on phone microphones: pitchy vs SwiftF0, octave errors on low voices, children and bass guitar, CPU cost; round-trip audio latency per device | Prototype | Phase 5 | pitchy with clarity gating and median filtering; tap calibration; MIDI preferred |
| Polyphonic scoring after the take: Basic Pitch ONNX on piano chords and guitar strums | Prototype | Phase 5 (optional feature) | MIDI only, or chord matching against pitch-class templates; labeled approximate |
| MCP client matrix: the v2 stateless server against Claude Desktop (stdio), claude.ai remote, ChatGPT developer mode, Gemini CLI with an API key, Antigravity and VS Code; bearer token vs OAuth; whether Tailscale Funnel supports streaming; the `.mcpb` bundle as a thin proxy | Prototype | Phase 6 | Fall back to the v1 SDK only for a key client that fails; deep links; JSON-response mode |
| Japanese stroke data for Hanzi Writer (the k1low package, the mnako converter, or PACE's own converter); quiz tolerance on touch screens | Prototype plus license check | Phase 5 | Ship Chinese first; add Japanese kana and kanji later |
| CEFR-J redistribution clause and current version | License | Before shipping the English pack (Phase 3–4) | Links plus model knowledge, labeled "approximate" ([olp-en-cefrj](https://github.com/openlanguageprofiles/olp-en-cefrj)) |
| Optional language packs: status of the official HSK 3.0 list; the Waller JLPT CC BY statement on a primary page; exact EDRDG acknowledgement wording; CC-CEDICT 3.0 vs 4.0; the kaikki.org data license | License | When each pack is built (Phase 4 onward) | Don't ship that pack; teach from model knowledge with an "approximate" label |
| Audio assets: provenance of the tonejs-instruments guitar samples; license of the abcjs default soundfont; whether smplr and Tone.js can share one AudioContext | License plus small prototype | Phase 5 | Splendid Grand piano (PD), FluidR3_GM (CC BY 3.0) and VCSL (CC0) ([midi-js-soundfonts](https://github.com/gleitz/midi-js-soundfonts)) |
| Model licenses: MediaPipe `.task` model cards; Piper, Kokoro and Moonshine voice licenses; whether sherpa-onnx's WASM build embeds GPL eSpeak NG; wav2vec2 phoneme models | License | Phase 5 | Web Speech synthesis only; no phoneme tier; camera stays "experimental" |
| Library details: AI SDK 7's native JSON-schema mode and repair hook for each provider; better-sqlite3 prebuilt binaries on Node 24 and 26; keyring behavior on headless Linux and WSL; the optimizer's minimum review count; the models.dev data license | Docs check | The phase that integrates each item (0, 0, 7, 4, 0) | PACE's own retry loop; an encrypted key file; skip the optimizer until enough reviews exist |
| Eval tooling: how to turn off promptfoo telemetry and its license after the OpenAI acquisition; whether Evalite 1.0 has shipped; whether autoevals can route through non-OpenAI providers | Docs check | Phase 7 | Plain Vitest evals ([TechCrunch](https://www.techcrunch.com/2026/03/09/openai-acquires-promptfoo-to-secure-its-ai-agents/)) |

**Everything else is settled** and needs no more work. That includes:

- **AI and MCP:** the provider SDK, the MCP SDK line, and skipping all memory libraries.
- **Storage and secrets:** the database, the keyring library and the spaced-repetition library.
- **Code:** the code editor, the Python and SQL runtimes, and the skip verdicts on WebContainers, Judge0 and H5P.
- **Music:** the theory library, the notation renderer and the MIDI library.
- **Vision and handwriting:** the vision stack and the stroke-animation engine.
- **Assessment and learning engine:** the build-it-yourself verdicts for assessment tasks, matrix puzzles, placement and mastery, plus dropping VARK.

Several further checks are possible but **unnecessary**:

- Asking the Council of Europe for permission to bundle the descriptor bank. Paraphrasing avoids the need.
- Asking the MaRs-IB authors or Sandia for an exception. The procedural generator replaces their items.
- Tracing OpenMAIC's license history. It is reference only.
- Reviewing Learn (Almost) Anything's course format. It is competitive curiosity.
- LiaScript or QTI export. These are Phase 7 extras.

A handful of facts change month to month and should be re-checked at Phase 6 and again when the spec is frozen: ChatGPT's plan rules, the list of hosts that support MCP Apps, the Antigravity CLI's MCP configuration, Safari's Web MIDI status, and Chrome's on-device speech rollout.

## Conclusion

The main risk is no longer which library to choose. It is whether the media features hold up on a mid-range phone, and whether each chat client speaks the 2026 MCP spec. Public documentation can't answer either question, so PACE's budget for further investigation belongs in the Phase 5 and Phase 6 prototypes, not in more reading. PACE also has a clear opening. None of the open-source course generators found, including DeepTutor, OpenMAIC and Learn (Almost) Anything, grounds its course design in external standards data. They ground in documents the user uploads. Pairing grounding packs with deterministic checkers (tonal for music theory, Exercism's canonical tests for code, lexicon packs for vocabulary) is where PACE can be measurably more accurate than they are.

The license work is also part of the product. "Free, MIT, runs locally" stays true only if a CI step fails the build whenever a GPL, non-commercial or unlicensed dependency, or one of the lure repos, gets in. Adding that check in Phase 0 costs little and protects every contribution after it.
