# Architecture

This is a guide to how PACE is put together, for a developer who is new to it. It was written from the code as it stood on 12 November 2026 (phases 0 to 2 built, with later parts added since). Every statement names a file or a document where it can be checked. Where the spec describes something that is not built, this document says "not built".

Where to look for other things:

- `docs/DECISIONS.md` is the source of truth for contracts. If this guide and `DECISIONS.md` disagree, `DECISIONS.md` wins and this guide has a mistake.
- `docs/STATUS.md` says what is built, how it was checked and what is left.
- `spec/` is the original design. Parts of it are out of date; where code and spec differ, the code and `docs/DECISIONS.md` win.
- `docs/LEARNING_SCIENCE.md` explains why the learning design is what it is.

## 1. What the app is

PACE is a local app for one owner. A Node server on `127.0.0.1` serves a React interface to an Edge or Chrome window. The server keeps all data in SQLite on the owner's computer. For each piece of AI work it calls the engine the owner chose: their own Claude Code in the background (`claude -p`), the Anthropic API with their own key, or an OpenAI-compatible service they name (section 5). There is no cloud backend of its own.

Four rules shape most of the code (`spec/00-overview.md` §0, `docs/DECISIONS.md` §2.4):

1. **Code decides what code can decide.** Dates, scores, grades from rubric points, schedules, mastery, trait statuses and experiment verdicts are computed in code. The model writes content, grades open answers and words things.
2. **Every model output is checked by code before it is stored.** Schemas, reference checks and a single commit transaction.
3. **Mastery and scheduling follow only from receipts.** A receipt is an append-only record of one graded answer.
4. **The core has no network code.** Anything that touches the network or starts a process lives elsewhere.

## 2. Packages, and what each may depend on

```mermaid
flowchart LR
  web["apps/web<br/>React interface"]
  server["apps/server<br/>Hono HTTP server"]
  launcher["apps/launcher<br/>launch.mjs"]
  ai["packages/ai<br/>engine adapters, mock"]
  core["packages/core<br/>rules, tasks, jobs"]
  db["packages/db<br/>SQLite schema, migrations"]
  claude(["claude -p<br/>child process"])
  sqlite[("pace.db<br/>SQLite")]

  web -- "HTTP and SSE" --> server
  web -. "types, and @pace/core/spans" .-> core
  server --> core
  server --> db
  server --> ai
  ai --> core
  core --> db
  db --> sqlite
  ai -- "spawns" --> claude
  launcher -- "starts if needed, opens a window" --> server
```

Dotted lines are imports at build time, not calls at run time. The package scope is `@pace/` (`package.json` in each package).

| Package | Contains | May import | Must not |
|---|---|---|---|
| `packages/db` | Drizzle schema (`src/schema.ts`), JSON column types (`src/courseTypes.ts`), `openDb()` with migrations (`src/index.ts`), `migrations/` | `drizzle-orm`, `better-sqlite3`, `ulid`. No workspace packages | — |
| `packages/core` | Everything with a rule in it: task runner, job runner, budget, prompts, content checks, grading, mastery, scheduling, placement, replanning, tutor rules, profile and experiments, the DTOs shared with the web app (`src/api.ts`) | `@pace/db`, `ts-fsrs`, `zod`, and Node's `fs`, `path`, `os`, `crypto` | Network and process modules, `fetch`, `WebSocket`, `eval`, `new Function`, dynamic `import()` |
| `packages/ai` | `ClaudeCodeAdapter` (`src/claudeCode.ts`), `MockAdapter` and Demo content (`src/mock.ts`, `src/demoContent.ts`) | `@pace/core` (the interface and error types) | Reach into the database (it has no dependency on `@pace/db`) |
| `apps/server` | The HTTP server: guards, routes, job handlers, wiring (`src/app.ts`, `src/services.ts`, one file per feature) | `@pace/core`, `@pace/db`, `@pace/ai`, `hono`, `zod` | — |
| `apps/web` | The React interface and the safe renderers | `@pace/core` as a dev dependency, for types and one runtime module, `@pace/core/spans` | Import `@pace/db` or `@pace/ai` |
| `apps/launcher` | `launch.mjs`, `make-shortcut.ps1`: starts the server if it is not running, opens the window | Node's own modules only. It is not a workspace package | — |

How these rules are enforced:

- **The core's ban on network code** is enforced twice: by ESLint (`eslint.config.js`: `no-restricted-imports` for `http`, `https`, `net`, `tls`, `dgram`, `dns`, `child_process`, `worker_threads`, `cluster`, `undici`, `ws`, `axios` and `node-fetch`; `no-restricted-globals` for `fetch`, `WebSocket`, `XMLHttpRequest`, `EventSource`; `no-eval`, `no-new-func`, and no dynamic `import()`), and by a test that reads every source file (`packages/core/src/boundaries.test.ts`).
- **The core does touch the database.** It runs Drizzle queries and transactions. "No network code" is the rule, not "no I/O". `packages/db` is imported by `core`, not the other way round.
- **Only `packages/ai`, `apps/launcher` and `scripts/license-check.mjs` import `child_process`** (a search of the repository on 12 November 2026). The server does not. The spec says only `ai` and `server` may touch the network or start processes (`spec/12` §12.6). The launcher and the license script are additions, and no lint rule covers them.
- **`apps/web` not importing `db` or `ai`** rests on its `package.json` listing neither. No lint rule checks it.
- **Shared shapes.** `packages/core/src/api.ts` holds the plain data types the server sends and the web app reads. The web app imports them as types.
- **One process writes the database:** `apps/server`. The scripts (`scripts/benchmark.ts`, `grader-audit.ts`, `try-skill.ts`) build the server's own `createApp` and `createServices` in-process against a separate data folder.

## 3. How a request flows, from the window to the database

```mermaid
sequenceDiagram
  participant W as App window (apps/web)
  participant S as Hono app (apps/server/src/app.ts)
  participant R as Route file (apps/server/src/*.ts)
  participant C as packages/core
  participant D as SQLite (packages/db)
  W->>S: GET /api/session (once, and again after a 401)
  S-->>W: token (random, held in memory)
  W->>S: request with x-pace-token and x-pace-profile
  S->>S: Host, Origin, Sec-Fetch-Site, token checks
  S->>R: matched route
  R->>C: call a core function
  C->>D: synchronous Drizzle query or transaction
  D-->>C: rows
  C-->>R: result
  R-->>W: JSON built field by field (a DTO)
```

1. **The window** is a normal browser tab in an Edge or Chrome app window (`apps/launcher/launch.mjs` runs `msedge.exe --app=http://127.0.0.1:5317/launch?k=<this run's secret>` with its own browser profile folder; section 11, "The launch secret"). The interface is React with React Router and TanStack Query (`apps/web/src/App.tsx`, `apps/web/package.json`). All server calls go through `apps/web/src/api.ts`. It fetches the session token from `/api/session`, adds `x-pace-token` and `x-pace-profile` to every call, and fetches a new token once if the server answers 401 (the server restarted).
2. **Guards run first** (`apps/server/src/app.ts`, first middleware): the `Host` header must be `127.0.0.1:<port>` or `localhost:<port>`; an `Origin` header, when present, must be the app's own; `Sec-Fetch-Site: cross-site` is refused. `/api/session` gives the token only to a window that shows this run's launch proof. Then every `/api/*` route except `/api/session` needs the right token. Section 11 covers these.
3. **The active profile** is read from `x-pace-profile` (`activeProfileId` in `app.ts`). An unknown id is ignored. Rows that belong to no profile (engine-level) are visible to everyone; call logs and jobs are filtered to the active profile.
4. **Routes** are registered by one function per feature: skills, lessons, reviews, placement, tutor, prompts, replanning, learner profile, reports (`registerSkillRoutes`, `registerLessonPlayRoutes`, … in `app.ts`). A route validates its body with Zod, calls core functions, and returns a DTO.
5. **The database is synchronous** (`better-sqlite3` through Drizzle). A route that changes more than one row uses `db.transaction(...)`.
6. **The server decides what the browser may see.** For lessons, `viewLesson` (`packages/core/src/lessons/session.ts`) rebuilds each step field by field. A question's answer key and explanation are left out until the rules allow them (`apps/server/src/lessonPlay.ts`; `docs/DECISIONS.md`, part 3). The tests check this at the network level (`e2e/phase1-lesson.spec.ts`).
7. **Long AI work does not run inside a request.** A route enqueues a job and returns; the window follows progress over server-sent events (`GET /api/jobs/stream`; the client reads it with `fetch` so it can send the token header, `apps/web/src/api.ts`). **Short AI work does run inside a request:** grading an answer (`gradeAttempt`, called from `lessonPlay.ts`, `reviews.ts`, `placement.ts` and `replan.ts`), the engine self-test, and each tutor turn (`apps/server/src/tutor.ts`).
8. **The built web app** is served by the same server from `apps/web/dist` for any path that is not `/api` (`app.ts`, last block), with a Content-Security-Policy on HTML responses. During development, `pnpm dev` runs Vite on port 5173 and the server on 5317, with the Vite origin allowed when `PACE_DEV` is set (`apps/server/src/main.ts`).
9. **Idle shutdown.** With no request and no running job for two hours, the server stops itself (`apps/server/src/main.ts`, `PACE_IDLE_MS`).

## 4. The AI task system

Every structured AI operation is a typed **task**. The code is in `packages/core/src/tasks/`.

### 4.1 What a task is

`AiTask<I, O>` (`tasks/types.ts`) has:

- `id`, `promptFile`, `tier` (`deep`, `standard` or `fast`) and `schemaVersion`;
- `getRevision(db, ctx)`: the current revision of the thing the task acts on;
- `buildInput(db, ctx)`: gathers the task's data from the database;
- `outputSchema`: a Zod schema, also turned into a JSON Schema for the engine;
- `postValidate`: checks Zod cannot express (references, cycles, catalog membership);
- `onResult(tx, ctx, out, meta)`: stores the result, synchronously, inside the commit transaction.

Tasks that exist today, and the file that defines each (the prompt files are in `runtime-prompts/`):

| Task id | Defined in | Tier |
|---|---|---|
| `skill.teachability` | `packages/core/src/skills/teachability.ts` | deep |
| `course.map` (outline mode and level mode) | `course/tasks.ts` | deep |
| `lesson.build` | `lessons/tasks.ts` | deep |
| `content.verify` (solve, review) | `lessons/tasks.ts`; placement solve in `placement/tasks.ts` | deep for lessons, standard for placement |
| `answer.grade` | `grading/receipts.ts` (the audit has its own copy, `evals/auditTask.ts`) | standard |
| `placement.items`, `placement.summary` | `placement/tasks.ts` | standard |
| `course.replan` | `replan/task.ts` | standard |
| `profile.analyze` | `profile/analyze.ts` | deep |
| `profile.explain` | `profile/explain.ts` | standard |
| `profile.probe` (with its own `content.verify` solve and review) | `profile/probeTasks.ts` | standard; deep for the two checks |
| `engine.selftest` (diagnostic, not a product task) | `tasks/selftest.ts` | — |

The tutor (`tutor.chat`) is not an `AiTask`. It is a conversation (section 4.5).

Every task in the spec now has code. (`exam.build`, `exam.grade`, `answer.grade_image` and the tasks of the later phases are listed under "Added since this guide was first written".)

### 4.2 One run, step by step

`TaskRunner.run` (`tasks/runner.ts`):

1. **Idempotency.** `task_instances.idempotency_key` is unique. If a run with the same key already succeeded, its stored output is returned and nothing is called ("replayed"). If it is running or queued, the answer is `in_progress`. If it failed, went stale or was cancelled, the same row is reused and tried again: it applied nothing, so trying again is safe. This is how jobs resume. A retry is refused while the earlier attempt's call is still stopping.
2. **Instance row.** The runner records `task_id`, profile, the thing acted on (`ref`), `input_revision`, `prompt_version` (a hash of the shared and task prompt templates, `prompts.ts`), `schema_version` and status `running`.
3. **Envelope.** The input sent to the engine is the task's own data plus an envelope: `task_id`, `task_instance_id`, `input_revision`, `prompt_version`, `schema_version`, `today`, `instruction_language`, `app_name` (`docs/DECISIONS.md` §2.3).
4. **Repair loop.** Up to three attempts (`MAX_REPAIRS = 2`). Each attempt reserves one call from the budget, writes a log row with status `sending`, calls the adapter, then validates the output with Zod and `postValidate`. If it fails validation, the next attempt's input also carries `repair: { validation_errors, previous_output }`. After the last attempt the instance is `failed` and the errors are kept.
5. **Commit.** One transaction (`commit` in `runner.ts`): re-read the instance; if it is no longer `running` (cancelled), stop. Compare `getRevision` now with the revision when input was built; if it differs, mark the instance `stale` and stop. Otherwise run `onResult`, then mark `succeeded` and store the output. A stale, cancelled or duplicate result is never stored.

What counts as the "revision" depends on the task: a skill's `revision` column (`skills/context.ts`, `skillRevision`; -1 once deleted), a lesson's revision (`lessons/tasks.ts`), whether a content version is still `checked`, or whether an attempt still exists. Deleting what a task acts on therefore makes its late result stale.

Tests for these rules: `packages/core/src/tasks/runner.test.ts` (including a property test), `lessons/tasks.test.ts`, `skills/teachability.test.ts`.

### 4.3 Calls, logs and the budget

- **`ai_call_log`** has one row per call. It is written before the call is sent (status `sending`) and updated when the call ends. After a restart, rows still `sending` are closed as interrupted (`recoverInterrupted`).
- **Bodies** (the request and the reply) are stored as files named by a hash, under `<data folder>\media\logs\`, referenced from the row. They are served for 30 days and then removed by a sweep at start-up and every 6 hours, and are never served past 30 days even if the file is still there (`apps/server/src/services.ts`, `callBodyExpired`). The metadata row stays.
- **The budget** (`packages/core/src/budget.ts`) caps calls and output tokens per local day. Defaults are 150 calls and 1,500,000 output tokens (`apps/server/src/services.ts`, `readConfig`; the owner can change them in Settings). Three things add up to "spoken for": finished calls (read from the log; a call that never started because Claude Code was missing or signed out does not count), calls in flight, and calls a running job still expects to make (`hold`). Every dispatch, including each repair attempt, is reserved before it is sent.
- **Plan limits.** When the engine reports a usage limit, `pauseForRateLimit` (`services.ts`) pauses queued jobs, remembers the reset time in `engine-state.json` in the data folder, and resumes them when the time passes. A "dispatch gate" stops new jobs from starting meanwhile.

### 4.4 The job runner

`JobRunner` (`packages/core/src/jobs/runner.ts`) runs background work stored in `generation_jobs`.

- A job has a `kind`, a `ref`, `params`, a `priority` (0 the learner is waiting, 1 the next lesson, 2 verification, 3 everything else), a named `stage`, `progress` (0 to 100), `reserved_calls` and `used_calls`.
- At most `engine_config.concurrency` jobs run at once (default 2, a setting from 1 to 4).
- Before a job starts it takes a `hold` on the calls it still expects. If the daily budget cannot cover them, the job is `paused`, not failed.
- A handler calls `ctx.checkpoint()` between AI calls. If the job was cancelled it throws `JobCancelled`. A handler throws `JobPaused` to stop for now (plan limit or cap). `Paused` jobs are requeued at local midnight, when a plan limit resets, and at start-up.
- After a restart, jobs left `running` are put back in the queue (`resumePending`). Handlers read their state back from the database, so they continue where they stopped.
- Progress is pushed to listeners (`onChange`), which `GET /api/jobs/stream` turns into server-sent events.
- `JobRunner.stop()` is called at shutdown, before the database closes.

Job kinds and where they are registered: `engine.check` (`services.ts`); `skill.teachability`, `course.outline`, `course.levels` and `lesson.generate` (`apps/server/src/skills.ts`); `placement.prepare` and `placement.summary` (`placement.ts`); `course.replan` (`replan.ts`); `profile.analyze` (`learningProfile.ts`). `runJobTask` (`skills.ts`) is the bridge from a job step to `TaskRunner.run`; it turns each outcome into a pause, a stop or an error, and retries a stale result up to three times.

### 4.5 The tutor

The tutor streams text and uses an application-level tag protocol, because the background process runs with no tools (`docs/DECISIONS.md` §2.17).

- **What it is told** is built field by field by `tutorContext` (`packages/core/src/tutor/context.ts`). On a step the learner must try first, the input has no key, explanation or claim.
- **One turn** (`tutor/engine.ts`): the reply streams; tool tags (`<tool name="…">{json}</tool>`, `tutor/toolTags.ts`) are removed and validated; a tool that returns a result ends the turn.
- **A filter** (`tutor/leakFilter.ts`) holds replies back in sentence-sized pieces and replaces a piece that states a protected answer.
- **Tools** (`tutor/tools.ts`): `run_check` (arithmetic, a whitelisted music-theory call, or a code snippet run in the asking window's sandbox), `confidence_pick`, `show_widget`, `play_notation`, `speak` (words shown, and said by a voice on the learner's own device when they press Play), `open_sandbox` (code the learner changes and runs in their window; nothing comes back), `add_review_item`, `save_note`, `log_observation`, `suggest_break`, `mark_told`. Each is validated, checked against what the step allows, and filtered like the reply. A reply and its tools are for the step they were asked on: when the step changes, the rest is dropped.
- **Beside a review question** (`tutor/reviewContext.ts`): until the grade exists the tutor is given the question as shown and nothing else. One conversation per sitting and lesson (`tutor_threads.review_key`).
- **A question the learner asks to remember** (`tutor/reviewItems.ts`, table `tutor_review_items`) is stored as a content version of kind `review_item` and becomes a review card only after an independent `content.verify` pass. Its card is filed under `added:<id>`, apart from the concept's own card and mastery. **Notes** about the learner (`tutor_notes`) are given back to the tutor on later turns; the learner reads and deletes them in the panel.
- **The server** (`apps/server/src/tutor.ts`, `tutorSessions.ts`) keeps one long-lived engine process per open thread, closes it after 10 idle minutes, and records every turn with `TaskRunner.beginChatTurn`, so it appears in "What was sent" and counts toward the daily cap.
- **Every tool the spec names for the tutor is built** (`apps/server/src/tutor.ts`).

## 5. The AI adapters and Demo mode

The interface is `ProviderAdapter` in `packages/core/src/provider.ts`:

- `status()` reports ready, not chosen, not installed, not signed in, or error;
- `runStructured(req)` runs one structured call;
- `openChat(req)` opens a conversation for the tutor.

There are four adapters. Which one is used is `engine_config.adapter` (`claude_code`, `anthropic_api`, `openai_compatible` or `mock`), or the `PACE_FORCE_ADAPTER` environment setting (`services.ts`, `getAdapter`). A new installation holds a fifth value, `none`: PACE never picks for the owner. `NotChosenAdapter` (`packages/ai/src/notChosen.ts`) then stands in, runs nothing and ends every call with "no AI engine is chosen yet". The owner picks one on the welcome page (`EngineSetup` in `EngineChoice.tsx`) or in Settings → AI engine; a paired device can see which, but cannot change it or see a key.

### 5.0 The API engines (bring your own)

- **Anthropic API** (`packages/ai/src/anthropicApi.ts`) uses the official `@anthropic-ai/sdk` with a fixed base URL (`https://api.anthropic.com`), so `ANTHROPIC_BASE_URL` or any other setting can't send the key elsewhere. Structured tasks ask for JSON through `output_config.format` with a strict form of the task's schema (`strictSchema` in `apiShared.ts` drops the keywords structured output does not accept and closes every object). When the service turns that schema down, the call is repeated once with the schema only in the instructions, and that task is remembered as "loose". The tutor streams. Default models: `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`, editable per level.
- **OpenAI-compatible** (`packages/ai/src/openaiCompatible.ts`) calls `<address>/chat/completions` with plain `fetch`: `redirect: 'error'`, a time limit, and replies capped at 20 MB. It asks for JSON in falling order (a JSON schema, then a JSON object, then none) and remembers per address the first form a service accepts. `<think>` blocks from reasoning models are removed, in streams too. Pictures are sent only when the owner says the models can read them. The address must be `https`, or `http` on this computer (`checkServiceUrl`), with no user name, query or fragment in it.
- **A service key is bound to its service.** An OpenAI-compatible key is saved together with the origin of the address it was typed for (`for` in the key file), and is handed to the adapter only while the engine's address has that origin. Change the address to another service and the old key stays unused until a key is saved for the new one, so a key can never follow an address change.
- **A reply that holds the key is refused,** structured (the raw body, the text put together from its parts and the decoded output are all checked: `refuseEchoedKey`) or streamed (`KeyEchoFilter`, which holds back a stream's tail that could be the start of the key). Refusal text from a service is cleaned of the key before it is shortened, and keys may hold only characters that read the same in JSON. Both engines refuse redirects. The model named in Settings, not the one a service reports, is what the call log records.
- **Keys** (`apps/server/src/engineKeys.ts`) live in `<data folder>/engine-keys.json`, not in the database, so a profile export or backup never holds one. On Windows each key is sealed with DPAPI for the current Windows account, by `powershell.exe` from System32 with the key on stdin only; elsewhere the file is written with mode 0600. `PUT /api/engine/key` sets or removes a key; no route ever returns one, and a paired device can't reach the route (`REMOTE_LOCAL_ONLY`). Errors are redacted (`redact` in `apiShared.ts`) before they are logged or shown.
- **Failures** map onto the same kinds as Claude Code's: a refused key is "not signed in", 429 is "rate limited" (with the service's `retry-after`), a missing model or address is "not installed". The engine notice on Today names the chosen engine (`apps/web/src/pages/EngineNotice.tsx`).

### 5.1 The Claude Code adapter

`packages/ai/src/claudeCode.ts`.

- **Finding Claude.** A path the owner set in Settings wins, then `PACE_CLAUDE_PATH`, then `PATH` and the usual install folders. A `.cmd` shim is resolved to the `.exe` it runs, because a shim cannot be started without a shell (`findClaude`).
- **Status.** `claude --version` and `claude auth status`. Neither spends plan usage. Only the signed-in flag and plan name are read. The result is cached for 60 seconds.
- **One structured call** (`structuredArgs`, `runStructured`):
  - a fresh temporary folder `pace-call-*` is the working directory and holds the system prompt file;
  - the command line is `claude -p --safe-mode --tools "" --disable-slash-commands --no-session-persistence --output-format stream-json --verbose --system-prompt-file <file>`, plus `--json-schema <schema>` when the schema is 24,000 characters or fewer, plus `--model <alias>` from the tier map;
  - the input JSON goes to **stdin**, never on the command line; the process is started with an argument array, never through a shell;
  - the process is killed on timeout (120 s for `fast` and `standard`, 600 s for `deep`, set in `tasks/runner.ts`) or when the job is cancelled; the folder is deleted afterwards (`sweepStaleTempDirs` removes folders left by a crash);
  - the result event supplies `structured_output`, `usage`, `modelUsage` and `duration_ms`. If there is no structured output, the adapter tries to read JSON from the text. If that fails it returns the text, which fails validation and earns a repair retry, so its usage is still counted.
- **Failure kinds** (`AdapterError`): `not_installed`, `not_signed_in`, `rate_limited`, `timeout`, `cancelled`, `process`, `bad_output`. A usage limit is recognised from the status code, from the text, or from a rejected rate-limit event, and carries the reset time when known.
- **The tutor chat** (`ClaudeChatSession`): one process with `--input-format stream-json --output-format stream-json --include-partial-messages`, kept open between turns. Ending a reply ends that process.
- **Never done:** reading or storing Claude credentials, using `--bare`, or putting prompt or learner text on a command line (comment at the top of `claudeCode.ts`; `docs/DECISIONS.md` §2.1).
- **Tier map.** `deep`, `standard` and `fast` map to the aliases `opus`, `sonnet` and `haiku` by default, stored in `engine_config.tier_map` and editable in Settings. Model names are configuration, not logic.

### 5.2 The mock adapter and Demo mode

`packages/ai/src/mock.ts`, `demoContent.ts`.

- The mock returns a fixed, schema-valid sample for each task that has a fixture: teachability, course map, lesson, verify, grade, placement items and summary, replan, profile summary, and the self-test. It also answers tutor messages.
- It has failure modes for tests: invalid once, invalid always, not JSON, adapter error, rate limited.
- **Demo mode** is the mock selected as the engine in Settings. It makes no AI calls. Demo content is one small sample course whatever the subject, and the benchmark's subject checks are meaningful only with the real engine.
- Every unit test and every end-to-end test uses the mock (`packages/core/src/testing.ts`, `playwright.config.ts`).

### 5.3 Prompts

`runtime-prompts/*.md` are product code. `packages/core/src/prompts.ts` renders the system prompt as the shared principles (`00_shared_principles.md`) plus the task prompt, with `{{app_name}}`, `{{instruction_language}}` and `{{today}}` filled in. The input JSON travels separately. The prompt version is a SHA-256 hash of the two templates. Edits the owner makes in Settings are kept in `<data folder>\prompts` and win over the shipped file; only shipped file names can be edited (`apps/server/src/prompts.ts`).

## 6. The content lifecycle: checks, independent verification, publish

All of this is for lessons (`packages/core/src/lessons/`, `content/verify.ts`) and runs inside the `lesson.generate` job (`apps/server/src/skills.ts`). The job repeats one step at a time, reading its state from the database each time, so a restart continues where it stopped.

```mermaid
flowchart TD
  A["lesson.build<br/>code checks run inside validation"] -->|"stored as status 'checked'"| B["content.verify solve<br/>blind: no keys, rubrics, hints, teaching text"]
  B --> C["code compares the blind answers with the keys"]
  C --> D["content.verify review<br/>full content, solutions, comparison"]
  D -->|pass| P["published"]
  D -->|"fix: patches by item id"| E["patches applied and re-checked<br/>new version, status 'checked'"]
  E --> F["one more review of the patched version"]
  F -->|pass| P
  F -->|"not pass"| R["rejected"]
  D -->|regenerate| R
  R -->|"first time"| A
  R -->|"second time"| X["job fails visibly"]
```

1. **Build and check** (`lessonBuildTask` in `lessons/tasks.ts`). `postValidate` runs `checkLesson` (`lessons/checks.ts`), and a failure is sent back as a repair. It checks segment order (every concept opens with `open_gap` then `predict`, ends with `verify` then `close`), that verify items are free recall with no hints, hint leaks (a hint must not contain the answer), links (only allowlisted `https` hosts, `content/links.ts`), SVG elements (an allowlist), references, unique item IDs, and the capability catalog. A build that passes is stored as a `content_versions` row with status `checked`.
2. **Solve** (`contentSolveTask`). A fresh call receives a whitelist built by code (`lessonSolveItems`): each item's id, type, prompt, the options the learner would see, and the stimulus needed to answer. It returns its own answers.
3. **Compare** (`compareKeys`, `content/verify.ts`). Code compares those answers with the keys: `match`, `mismatch` or `needs_judgment`. Anything code cannot parse needs judgment.
4. **Review** (`contentReviewTask`). A second fresh call gets everything, plus the solutions and the comparison, and returns a verdict (`pass`, `fix` or `regenerate`) with issues and patches keyed by item id.
5. **Decide** (`applyReviewDecision`, no AI call). `pass` publishes. `fix` applies the patches in code and re-runs the checks. If they pass, the old version becomes `superseded`, a new version is stored as `checked` with the blind solutions carried over and the comparison recomputed, and it gets one more review (`patched_version`). If that review does not pass, the version is `rejected`. `regenerate` rejects.
6. **Regenerate once.** After a rejection the lesson is written again with the reviewer's findings (`MAX_GENERATIONS = 2`). After a second failure the job fails, and the learner sees fixed wording, not the reviewer's text, which can quote the lesson (`LESSON_NOT_VERIFIED`).
7. **Publish** (`publish` in `lessons/tasks.ts`). In one transaction the previous published version becomes `superseded`, the new one `published`, and `lessons.current_version_id` points at it. Only a published version is shown to a learner. A learner who starts a lesson is tied to that version (`lesson_progress.content_version_id`), and versions are never edited.

Other content: placement questions get checks and a blind solve, not the full review; a question the solver contradicts is dropped (`placement/tasks.ts`). Course maps are checked by code only (`course/checks.ts`); `content.verify` does not run on maps. Proof questions for "skip with proof" are stored as `proof` content versions (`apps/server/src/replan.ts`).

**Statuses in code.** `ContentStatus` in `packages/db/src/schema.ts` lists `draft`, `checked`, `pending_verification`, `verified`, `published`, `superseded` and `rejected`. The code only sets `checked`, `published`, `superseded` and `rejected`. The "verified" stage of the spec is held in the version's `verification` JSON (the solve, the review and the verdict), not as a status. `pending_verification` is for generated code, which is **not built** (Phase 4).

## 7. Grading, receipts, mastery and review scheduling

### 7.1 Grading an answer

The learner's answer is stored as an `attempts` row before anything grades it (`apps/server/src/lessonPlay.ts`). Then:

1. **Closed types** (multiple choice, multi-select, cloze, ordering, matching, short answer) are graded by code (`packages/core/src/grading/deterministic.ts`, `normalize.ts`). Numeric answers to a generated problem are checked against a key computed by the safe evaluator (`math/evaluator.ts`, `variants/template.ts`).
2. **A blank answer** ("I don't know") is `lapsed`, graded by code, with no AI call (`gradeAttempt` in `grading/receipts.ts`).
3. **Open answers** go to `answer.grade`, a separate fresh call. It sees only the question, rubric or key, the learner's words, the confidence and any tool results. It does not see the lesson, the hints or the tutor chat (`gradeItemFor`).
4. **Code cross-checks the grader** (`grading/grade.ts`): each criterion's status is the lower of what the grader said and what its points say; the grade derived from the criteria is "every criterion met means `recalled`; the core criterion missed means `lapsed`; otherwise `partial`"; the grade in effect is the lower of the grader's and the derived one, and a difference is flagged. `ungradable` is handled first, needs a reason, and skips the cross-check.
5. **A second grader** (another fresh call) runs for a `partial` within one rubric point of full marks, or whose core criterion was only partly met. The lower grade stands and a disagreement is flagged. If the second grader cannot be reached, nothing is written and grading can be retried (`needsSecondGrade`, `combine`).
6. **Rating.** `ratingFor` maps `lapsed` to `again`, `partial` or "told the answer" to `hard`, `recalled` with confidence 70 or more to `easy`, other `recalled` to `good`. `ungradable` has no rating.

Confidence is a four-band pick (90, 70, 50, 25) made before any feedback. A skip is stored as null and is never inferred (`CONFIDENCE_BANDS`).

### 7.2 Receipts

A receipt (`receipts` table, `packages/db/src/schema.ts`) records one graded answer: the node, the exact content version and item, the kind (`encode`, `review`, `pretest`, `transfer`, `audit`, `relearn`, `exam`), the learner's words, the grade, the model's own grade, the rating, the criteria, the grader's identity (adapter, model, prompt hash, or `code`) and flags.

- Its idempotency key is `receipt:<attempt id>:<kind>`, with a unique index, so grading twice writes one receipt (`writeReceipt`).
- **Append-only** is a rule of the code, not of the database. Nothing in the code updates or deletes a receipt; they go only when their skill is deleted (cascade). There is no database trigger that forbids it.
- A `practice` answer is graded for feedback only and writes no receipt.
- A `relearn` receipt (asking again after a lapse) has no rating and never moves the schedule.
- A generated procedure problem in a review is graded by code, with grader identity `code` (`writeCodeReceipt`).

### 7.3 What follows from a receipt

`afterReceipt` (`packages/core/src/reviews/cards.ts`) runs inside the transaction that wrote the receipt:

- the first rated `encode` receipt on a node creates its review card (`ensureCard`);
- a rated `review` receipt reschedules the card once (`scheduleReview`) and writes a `review_logs` row;
- a `review` receipt also records the outcome for any personal experiment the concept belongs to (section 9);
- the node's state is worked out again from all its receipts (`refreshMastery`).

**Scheduling** (`packages/core/src/scheduling/fsrs.ts`): `ts-fsrs` 6.0.0 with fuzz and minute-scale learning steps turned off, so the same history always gives the same dates. The first review is at most 3 days after learning and the second at most 9 days after the first (`DOSE_CAPS_DAYS`). That changes the due date only, not the scheduler's stability. Desired retention is the constant 0.90 (`DEFAULT_RETENTION`).

**Fitting the schedule to the learner** (`scheduling/fit.ts`, `scheduling/fitStore.ts`, `apps/server/src/scheduleFit.ts`; table `fsrs_params`). Once a learner has 64 reviews that each came a day or more after the one before, and again after every 100 more (or a month with at least one), the official FSRS optimizer (`@open-spaced-repetition/binding`, loaded on first use) is run on the earlier 80% of them. Under 400 reviews only its four starting values are kept. The result is judged on the newest 20%, which it never saw, by replaying each review through the scheduler: it must beat the parameters in use by three standard errors, and at least three of those held-out reviews must have been forgotten. A fit that does not pass is stored as `refused`. A fit that passes is offered on "How you learn"; only when the learner applies it are reviews booked with it (`scheduleParams`, read by `reviews/cards.ts` and the daily plan), and undoing it brings the standard timing back. `docs/SCHEDULE_FIT_SIMULATION.md` shows why the test is that strict, and that most fits will be refused.

**Mastery** (`packages/core/src/mastery/policy.ts`, `evaluateMastery`): a node's state is a pure function of its receipts, a policy and the learner's timezone. A receipt counts if its kind is in the policy's list, its score is at least the policy minimum, and it was not hinted or told. The default policy (`docs/DECISIONS.md` §2.7) needs a score of at least 0.85 on 2 or more separate local days, one at least 3 days after the first graded answer. A missed review moves a mastered node to `decaying`, and it returns to `mastered` only from receipts after the lapse. Placement (`pretest`) receipts never start a node (`refreshMastery`).

**The daily plan** (`packages/core/src/reviews/planner.ts`, `scheduling/fsrs.ts` `rankDue`): due cards are ranked by expected 30-day recall saved per expected minute, capped (Standard 12 for a 20-minute day, Quick 5), and mixed across skills. After a week away, the plan is a capped set, with no count of what is overdue.

## 8. The learner profile

Spec: `spec/07-learner-profile.md`. Code: `packages/core/src/profile/`, routes in `apps/server/src/learningProfile.ts`.

- **Versions.** `learner_profiles` stores each version of the profile: the questionnaire (`intake`), the traits, the playbook, the summary and the memory-activity metrics. The newest is in effect. Saving part 1 makes a usable profile at once, before any AI call (`traitsFromIntake` in `traits.ts`).
- **Traits are decided by code.** `traits.ts` holds the catalog (eleven traits), each one's status (`waiting`, `unknown`, `early_hint`, `settled`) and the safe defaults. Statuses are counted from receipts and the memory activities every time they are read (`currentTraits`, `behaviorEvidence`). "Profile complete" is never shown as a number. "When to review" settles once a schedule fit has been judged, whichever way it went. "Session length and breaks" settles once ten study sittings are over and the app has looked at whether answers fade late in them (`profile/sessionShape.ts`, `sessionShapeStore.ts`; table `session_readings`; `docs/SESSION_SHAPE_SIMULATION.md`). Either is unsettled again while a suggestion from it waits for the learner's answer.
- **A model only words the profile.** `profile.analyze` writes a summary, a playbook and some teaching values. Code refuses an answer that overrules what the learner said, sets a measurement that was not taken, or moves off the defaults without evidence (`profile/analyze.ts`; `docs/DECISIONS.md`, part 2a). After three failures the profile stands on code's values.
- **Memory activities.** The server makes a plan from a seed (`profile/plan.ts`); the browser runs it and times it; the server scores the answers in code and computes the metrics (`profile/score.ts`, `metrics.ts`, `spans.ts`). The browser reports four milestones and the server records the delay itself.
- **Personal experiments** (`profile/experiments.ts`, `experimentStore.ts`): one question at a time (examples or rules first, then hints or the worked solution, then text or visual). When a lesson is about to be written, each new concept gets a way by seeded permuted blocks within a stratum, written into the lesson's teaching plan. The outcome is the concept's first graded review. When each way has 15, one randomisation test runs (10,000 shuffles) and the verdict is stored; it is never tested again. `docs/LEARNING_SCIENCE.md` says how weak this is at 15 per way.
- **Suggested changes** (`profile/adaptations.ts`, table `adaptations`): a verdict for a different way than the one in use becomes a suggestion, written by code from the readout. Two more things can suggest a change: a session-shape reading that found a fade (a shorter session, never a longer one) and a schedule fit that passed (review timing from the learner's own results). A newer reading for the same thing replaces a suggestion still waiting, and one that no longer supports it takes the suggestion back. At most three are open. A declined one is not made again for 60 days. The learner applies, leaves or undoes. What is in effect for a field is its newest applied row. An applied change shapes lessons written from then on and never touches one already written.
- **The engine words a suggestion, and code checks the words** (`profile/explain.ts`, task `profile.explain`, column `adaptations.wording_json`). When the learner opens "How you learn" with a suggestion waiting, one job asks the engine to explain up to three of them from the facts code wrote. What the call is about is fixed in the job's own parameters, and the reply is checked against that (`checkExplanations`): one explanation each, no number code did not supply, no pressure, nothing stated as certain, nothing that rates the learner or sets them beside other people, and a line that says the change can be undone. Words that pass are stored with the suggestion and keyed to it as it stood; words that fail three times are never shown and not asked for again; an engine that could not be reached is asked again an hour later. Code's own wording shows first and stays on the page beside the engine's. English only (`docs/DECISIONS.md`, part 2j).
- **Stated versus measured** (`profile/mismatch.ts`): when the format experiment settles against the way the learner said they prefer, code finds the disagreement and the model words it.
- **"Need more information"** (`profile/checks.ts`): one kind only, for calibration. It is a short review sitting of four reviews that are due anyway, where the "how sure" pick cannot be skipped. Its rules (not in Quick sessions or the Focus profile, at most one a day) are in code. `profile.probe` and the paired mini-lessons are **not built**.
- **"That's not right"** (`trait_notes`): a note on a trait. It is shown back and given to `profile.analyze` as evidence. It never changes a status or a measured value. **A note gets a reply** (`profile/noteReply.ts`, `trait_notes.reply_json`, job `profile.reply`). Code writes four sentences from the trait as it stood when the note was saved (what was measured, what a note changes and does not, what the learner can change and where, what would settle it); they are stored with the note, dated, and never change. The engine (task `profile.explain`, prompt 03 with `"request": "note_reply"`) may then word two parts only: that the note was read, and what the learner can change. `checkNoteReply` refuses anything else, and after three refusals the app's own reply stands. Every number stays in the app's own sentences. A note can be taken back. An imported file's replies are dropped.
- **Lessons fit a session.** A level's lessons are planned for the shorter of the skill's minutes a day and the learner's session length (what they said, or a shorter one they applied) (`course/tasks.ts`, `sessionMinutesInEffect`).
- **A written "Need more information" check** (`profile/probe.ts`, `profile/probeTasks.ts`, `apps/server/src/probes.ts`, task `profile.probe`, table `profile_probes`). For the "help after a miss" question only. Code picks two reviewed concepts of one kind, the shakiest first, and tosses which gets hints and which the worked solution; the engine writes one practice problem and one question from memory for each, carrying both kinds of help; code checks it and `content.verify` solves and reviews it; the lesson player plays it. Its answers are `probe` receipts, which move no review. It counts, as two results of the `feedback` experiment in a stratum of their own, only when both problems were missed. It shares the one-a-day and three-a-week limits with the first kind of check (`profile_checks`).
- **Three designs of the written check** (wave 10): `feedback_pair` (above), and `sequencing_pair` and `format_pair`, each needing a pair of ideas its design can fairly use (`PAIR_NEEDS`), chosen by `prepareProbe` in the order the experiments run. A design with a recap is stored as a lesson body of `predict`, `resolve`, `verify` and `close` segments plus `probe.teach` (each recap as written); both practice problems are asked first, once each, and nothing is said about them until the end. Counting: `comparisonMet`, which is `bothHelpsMet` or `bothRecapsNeeded`. **A condition for counting must be a fact from before the randomized treatment;** anything wanted after it (five seconds on a recap, by the server's clock) is made true for everyone, not filtered on. The Focus profile closes a check that is under way. `/api/test/verdict` is a tests-only route.
- **Not built:** `chunk_check` and a written `calibration_set`. (The later look-back and the reply to a "That's not right" note are built; see "Added since".)

## 9. Course structure, placement and replanning

These are in the code but are not the focus here. In one paragraph each:

- **Courses** (`packages/core/src/course/`, `skills/`): `skill.teachability` decides full, partial or not suitable. The tier stored is the strictest of the model's, a weighted score's (`skills/teachability.ts`) and the code guardrail's (`skills/guardrail.ts`, seven categories). `course.map` writes an outline for the learner to approve, then the concepts level by level. Code checks every map (`course/checks.ts`: IDs, references, no cycles, templates).
- **Placement** (`placement/walk.ts`, `placement/tasks.ts`, `apps/server/src/placement.ts`): a can-do checklist, then a short walk that asks one question per strand and level cell, jumping up or down until each strand is bracketed or a cap is reached (4 questions per strand, 20 overall: `PER_STRAND_CAP` and `OVERALL_CAP` in `placement/walk.ts`). Code decides the result and the starting level. `placement.summary` may only explain it. Stage B (a pretest on each new concept) is **not built**.
- **Replanning** (`replan/`, `apps/server/src/replan.ts`): `course.replan` proposes typed changes (`skip_with_proof`, `compress`, `insert_remediation`, `reorder`, `adjust_pacing`). It may only touch lessons not yet started, and code checks every action when the proposal arrives and again when the learner accepts.
- **Lessons** (`lessons/plan.ts`): code groups concepts into lessons (at most 4, prerequisites first, fitted to the session length) and fixes each concept's teaching plan. The first lesson of a course is written automatically; starting a lesson queues the next one, and one level is kept mapped ahead.

## 10. Reports and the prompt editor

"Report a problem" (`packages/core/src/reports.ts`, `apps/server/src/reports.ts`) keeps a reason, an optional note and an evaluation case against the exact content version and item. The case holds the learner's answer and note only if they tick "Include my answer and this note". A reported review card is set aside. The lesson the report is about is then written again with what was reported (job `lesson.rewrite`; `enqueueRewrite` in `apps/server/src/skills.ts`), through the same checks, blind solve and review as a first writing. The published version stays in place until the rewrite passes. On publish (`publish` and `replaceReported` in `packages/core/src/lessons/tasks.ts`) the reports the builder was told about are closed, and the lesson's review cards ask the new version's questions with their schedules untouched (`docs/DECISIONS.md`, part 5d).

## 11. Safety boundaries

| Boundary | What the code does | Where |
|---|---|---|
| Local only | The server binds to `127.0.0.1`. | `apps/server/src/main.ts` (`HOST`) |
| Host and Origin | The `Host` header must be `127.0.0.1:<port>` or `localhost:<port>`. A present `Origin` must be the app's own (plus the Vite origin when `PACE_DEV` is set). `Sec-Fetch-Site: cross-site` is refused. No CORS headers are sent. | `app.ts`, first middleware |
| Session token | A new random token (24 random bytes, hex) is made each time the server starts and held in memory. Every `/api/*` route except `/api/session` needs it in `x-pace-token`. | `services.ts` (`token`), `app.ts` |
| Launch secret | A new random secret (32 bytes, hex) is made each time the server starts and written to `<data folder>/launch-key`. `/api/session` gives the token only to a request with the proof `/launch?k=<secret>` hands the window (`x-pace-launch-proof`), or with the secret itself in `x-pace-launch`. `createApp` requires the secret: no way of starting the app can leave the gate open by leaving it out. | `launchKey.ts`, `app.ts` (`/launch`, `launchedByPace`), `apps/web/src/api.ts` (`takeLaunchProof`) |
| Profiles | The window names a profile in `x-pace-profile`. An unknown id is ignored. Call logs and jobs are filtered by it. Profiles are a convenience, with no PINs, and are not private from other people using the same computer (`docs/DECISIONS.md` D5). In the window, every request is made as the profile that was open when it was made, and its answer is thrown away if the window has switched since. A switch unmounts the open profile's pages, empties the cached data (but for the list of profiles) and lands on `/`; a Back or Forward entry that belongs to another profile is never drawn. | `app.ts` (`activeProfileId`, `visibleTo`); `apps/web/src/api.ts`, `apps/web/src/App.tsx` |
| Profile deletion | Jobs and task instances are cancelled first, then rows are removed in one transaction. Skills take their course, receipts and reports with them (cascade). Call-log bodies that no row refers to are then deleted. | `app.ts` (`DELETE /api/profiles/:id`), `services.ts` (`purgeOldCallBodies`) |
| Static files | Paths are normalised and kept inside `apps/web/dist`. HTML gets `Content-Security-Policy` (`script-src 'self'`, `connect-src 'self'`, `object-src 'none'`), `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. | `app.ts`, last block |
| Credentials | The Claude Code adapter never reads or stores Claude credentials; it runs the owner's installed `claude`. API keys the owner gives are kept apart from the database and sealed (section 5.0). | `packages/ai/src/claudeCode.ts`, `apps/server/src/engineKeys.ts` |
| No untrusted text on a command line | Prompt and learner text go to the child through a prompt file in a temporary folder and through stdin. | `claudeCode.ts` |
| Isolation of AI calls | `--safe-mode --tools "" --disable-slash-commands --no-session-persistence`, an empty working folder per call. | `claudeCode.ts` (`ISOLATION_ARGS`) |
| Generated code | Never run on the server. It runs in the code sandbox (built in Phase 4): a second origin, `http://127.0.0.1:5318`, in a frame, with workers that have no network. | `app.ts`; `docs/DECISIONS.md` D12 |

**The launch secret.** Before it, the token was handed to any request with the right `Host` header. That kept other websites out, but not something that reached the port another way: a port forward someone set up on the computer (`netsh interface portproxy`, an SSH tunnel) passes the `Host` header through untouched. Now the server writes a fresh secret to the data folder each time it starts. Whatever opens the window (`apps/launcher/launch.mjs`, or the installed app's `apps/desktop/src/main.ts`) reads it there and opens `/launch?k=<secret>`. The server checks it in constant time and sends the window on to `/#pace-launch=<proof>`, where the proof is a hash of the secret, never the secret itself. A fragment never travels to a server. Before it draws, the app moves the proof into its own `localStorage` and wipes it from the address bar and history; `/api/session` asks for it in `x-pace-launch-proof`. It is not a cookie on purpose: cookies are not kept apart by port, so a cookie on `127.0.0.1` would also be sent to any other local service the window visited, while `localStorage` belongs to this origin and port alone. The installed app's reminder check sends the secret in `x-pace-launch` instead. `/launch` sits behind the same Host, Origin and remote-door guards as everything else, and a paired device never reaches it. A window left open across a server restart holds an old proof, so it is told to open PACE again from its shortcut.

**What it still does not stop.** A program running as the same Windows user can read the data folder, and so the secret. Nothing inside an app can keep out software the owner's own account runs; that is the operating system's job. The secret is in the window's first address, which stays in that window's own history in PACE's separate browser profile.

### 11.1 Safe rendering of model-written content

Every model-written string is untrusted (`apps/web/src/render/Safe.tsx`, `links.ts`).

| Content | Rule |
|---|---|
| Markdown | `react-markdown` with `rehype-sanitize`; raw HTML is not rendered; images and inputs are removed; links must be `https` on the allowlist (`links.ts`), otherwise shown as plain text. |
| KaTeX | `trust: false`, `strict: 'warn'`, `maxExpand: 200`, `throwOnError: false`. |
| SVG | Sanitised with DOMPurify (SVG profile; `script`, `foreignObject`, `a`, `image`, `use`, `style` and `href` attributes forbidden), then shown through `<img src="data:image/svg+xml…">`, where scripts do not run. The SVG namespace is added when the model leaves it out. |
| Mermaid | `securityLevel: 'strict'`, `htmlLabels: false`, rendered on demand, rejected over 6,000 characters, and the output is sanitised again with DOMPurify. |
| Widgets, code | **Not built** (Phases 3 and 4). The model never writes HTML, CSS or JavaScript for the app. |

Tests: `e2e/phase0.spec.ts` (hostile Markdown, SVG and Mermaid fixtures render inert, in Edge), and `apps/web/src/render/DevRender.tsx` is the page the test uses.

Server-side, the same idea applies to state: a model's output never changes mastery, scope or a trait value on its own say-so. Code applies rules to receipts, and the model's words go into stored text fields (spec/12 §12.4; sections 7 and 8 above).

### 11.2 What is sent to the AI engine, and how the owner can see it

- **What leaves the computer** is what the chosen engine sends to its service (Anthropic for Claude Code and the Anthropic API; the service the owner named for an OpenAI-compatible engine, or nothing for a model on the owner's own computer): the rendered system prompt (shared principles plus the task prompt) and the task's input JSON (the envelope plus the task's data). The one other thing the app's own code fetches is a model or sound file the owner has confirmed on the Downloads page, from the fixed address shown there (`apps/server/src/assets.ts`). Fonts are bundled, not fetched. `packages/core` cannot make a network call (section 2). Claude Code itself talks to Anthropic; that traffic is outside this code. The API engines' only outbound calls are to the service the owner chose, with the owner's key. The other way out is the optional remote door: a device the owner paired reads what it opens, over the owner's own Tailscale network (`apps/server/src/remote.ts`).
- **What a task input may hold:** the skill and the learner's request and goal; age range and accommodations; the profile's traits and playbook (`learnerContext` in `skills/context.ts`); course and lesson content; learner answers for grading; for `profile.analyze`, the questionnaire answers, memory-activity metrics and up to ten of the learner's trait notes (`profileAnalyzeInput`); tutor messages for the tutor. The questionnaire consent line says this (`apps/web/src/pages/HowYouLearn.tsx`).
- **What is held back by design:** a blind verifier's input has no keys or teaching text; the grader sees no lesson or tutor chat; the tutor's input has no key, explanation or claim on a step the learner must try first (sections 4.5, 6 and 7).
- **Seeing it.** Settings → "What was sent" lists the latest 100 calls and shows the full request and reply (`GET /api/calls`, `/api/calls/:id`, `apps/web/src/pages/Settings.tsx`). Full text is kept 30 days; the row (task, model, usage, duration) stays. The Settings page says the app can delete its own copies but not copies Anthropic keeps under the owner's plan. Settings → Usage shows calls, tokens and time per day and task (`GET /api/usage`).
- **Not sent:** Claude credentials, or a key to any service but its own. The owner's own Claude Code skills, hooks, tools and instructions do not reach a call, because of `--safe-mode` (verified on 9 November 2026, `docs/DECISIONS.md` §2.1).
- **Reports** keep the learner's own words out of eval cases unless the learner ticks "include" (`reports.ts`).

## 12. The database and migrations

- **Engine.** SQLite through `better-sqlite3`, with Drizzle ORM. `openDb` (`packages/db/src/index.ts`) sets `journal_mode = WAL`, `foreign_keys = ON` and `busy_timeout = 5000`, then applies pending migrations from `packages/db/migrations/` on every start.
- **Where.** `<data folder>\pace.db`, where the data folder is `%USERPROFILE%\.pace` or `PACE_HOME` (`packages/core/src/paths.ts`). Call-log bodies are under `media\logs\`, owner prompt edits under `prompts\`, server logs under `logs\`.
- **Migrations.** Thirty-five so far, `0000` to `0034`, in `packages/db/migrations/`, generated by `pnpm db:generate` (drizzle-kit) from `packages/db/src/schema.ts`. Each phase added its tables in new migrations. The data folder is `%USERPROFILE%\.pace`, or `PACE_HOME` if set (`packages/core/src/paths.ts`); no other folder is read or moved.
- **Tables (34).**
  - Engine: `profiles`, `engine_config` (one row, `default`), `task_instances`, `generation_jobs`, `ai_call_log`, `id_map`.
  - Courses: `skills`, `teachability_reports`, `equipment_items`, `course_maps`, `levels`, `units`, `nodes`.
  - Content and learning: `lessons`, `content_versions`, `lesson_progress`, `attempts`, `receipts`, `review_cards`, `review_logs`, `review_sessions`, `placement_sessions`, `replans`.
  - Tutor and reports: `tutor_threads`, `tutor_messages`, `observations`, `reports`.
  - Profile: `assessments`, `learner_profiles`, `experiments`, `experiment_observations`, `adaptations`, `profile_checks`, `trait_notes`.
- **Conventions.** Every table has a ULID `id` and `created_at` and `updated_at` in epoch milliseconds. Structured data is stored as JSON text columns with TypeScript types in `courseTypes.ts`. Rows that belong to a skill cascade on delete, and rows that belong to a profile cascade from the profile. A node is identified inside a skill by its `node_key`, not by a database foreign key.
- **`id_map` is created but nothing in the code reads or writes it.** The model's short IDs are kept as key columns (`nodeKey`, `lessonKey`, and so on) instead.
- **No other process writes the file.** A second copy of the app on the same data folder is not supported.

## 13. How it is tested

| What | Command | Notes |
|---|---|---|
| Lint, type-check, unit tests, license check | `pnpm run ci` | Runs `pnpm lint && pnpm typecheck && pnpm test && pnpm licenses:check` (`package.json`). Plain `pnpm ci` is pnpm's own clean-install command. There is no remote CI yet. `pnpm audit` is not part of it. |
| Unit and route tests | `pnpm test` (Vitest) | `packages/**/src/**/*.test.ts`, `apps/server/src/**/*.test.ts`, `apps/web/src/**/*.test.{ts,tsx}` (`vitest.config.ts`). They use the mock adapter and an in-memory database (`packages/core/src/testing.ts`). The server's route tests build the real Hono app against the mock. No test calls Claude Code. |
| End-to-end | `pnpm e2e` (Playwright) | The real server on its own port (default 5399, `PACE_E2E_PORT`) with a throwaway data folder and `PACE_TEST_CLOCK=1`, driven in Edge, in Demo mode (`playwright.config.ts`, `e2e/*.spec.ts`). `POST /api/test/clock` moves the app's clock forward so reviews come due; it exists only with that setting (`app.ts`). |
| Licenses | `pnpm licenses:check` | `scripts/license-check.mjs` fails on GPL, AGPL, non-commercial or unknown licenses (an unknown one fails closed). |
| Core boundary | `packages/core/src/boundaries.test.ts` | Reads every core source file for banned imports and calls. |
| Simulations | Vitest files | `packages/core/src/profile/experiments.sim.test.ts` (reports in `docs/EXPERIMENT_SIMULATION.md`), `profile/profile.sim.test.ts` (`docs/PROFILE_SIMULATION.md`), `apps/server/src/learningLoop.sim.test.ts` and `packages/core/src/sim/learners.ts` (simulated learners through placement, lessons and reviews). They test the rules against made-up learners. They are not evidence about real learners. |
| Benchmark | `pnpm eval:benchmark` | 24 subjects (`evals/benchmark.json`) through the app's own routes, one throwaway data folder per subject. It prints how many AI calls it would make and stops, unless `--yes` (real engine) or `--mock`. Automatic checks only; no judge scores. The report is `docs/BENCHMARK.md`; the latest holds the teachability check only. |
| Grader audit | `pnpm eval:grader` | The gold set in `evals/gold/` (89 items, from the unrelated MIT plugin) through the same task, prompt and cross-check as the app, one item per call. It stops and says the call count unless `--yes` or `--mock`; `--sample n` takes a seeded sample. It fails under 30 items or 3 runs, below QWK 0.60 or above 0.15 leniency bias. The report is `docs/GRADER_AUDIT.md`. `--render <saved audit> [--to file]` writes a saved audit's report again with no grading. Every report has a section on the owner's own marks (`evals/marks/owner-marks.jsonl`, see "Wave 9" below); it never changes the verdict. |
| Engine checks | `pnpm prove:tutor`, `pnpm try:skill "<subject>"` | Real Claude Code calls (3 and 4 larger ones). |

The benchmark and the audit are the only parts that spend real plan usage, and both ask first. The unit and end-to-end suites never do.

## Added since this guide was first written (Phases 3 to 5)

The sections above describe phases 0 to 2. Several things were merged afterwards, and where a line above says they are "not built", this section is the newer word:

- **Interactive widgets.** Eight components configured by JSON alone: schemas, catalog, sanity checks and what may be sent to the browser are in `packages/core/src/widgets/`; the components are in `apps/web/src/widgets/`; a widget is a step in the lesson player (`packages/core/src/lessons/session.ts`). A model picks a widget by name and fills in its params; it never writes markup or code (`docs/DECISIONS.md`, the widget catalog entry).
- **Level exams, capstones, transfer questions and the Progress page.** `exam.build` and its lifecycle are in `packages/core/src/exams/`, the pass rule in `exams/policy.ts`, the routes in `apps/server/src/exams.ts`; transfer questions in `packages/core/src/transfer/` and `apps/server/src/transfer.ts`; recall at 7, 30 and 90 days in `packages/core/src/dashboard/retention.ts`. A level exam is timed (`exams/timing.ts`): the time allowed is worked out by code, the start and the deadline are stored on the sitting and only the server's clock counts, drafts are saved as the learner types, and nothing is taken after the deadline. `examsToday` gives Today one line per level for each state an exam can be in.

- **The code sandbox (Phase 4).** A second origin on its own port (`apps/sandbox`, served by `apps/server/src/sandbox.ts`; 5318 by default, `PACE_SANDBOX_PORT`) runs learner and generated code in workers with no network, no app API and no app storage, with time, memory and output limits. Runners: Python (Pyodide), JavaScript and TypeScript (QuickJS), HTML and CSS, SQL (sql.js). The rules for code exercises and how a run is judged are in `packages/core/src/code/`; the editor is in `apps/web/src/code/`. Before a lesson with code is published, a browser window runs its own solution against its own tests (`apps/server/src/codeCheck.ts`). Generated code never runs on the server.
- **Music (Phase 4).** Music-theory keys are worked out by a small whitelisted set of `tonal` calls in `packages/core/src/music/` and never taken from a model; templates there generate fresh problems for reviews. Sound (Tone.js and a synthesised instrument) and notation (abcjs) are in `apps/web/src/music/`; no sound file is bundled or fetched.
- **Procedures, extended (Phase 3).** A variant template may name up to six steps, each checked by code (`packages/core/src/variants/steps.ts`); an `erroneous_example` exercise holds a worked solution with exactly one wrong step (`packages/core/src/procedures/erroneous.ts`); and a procedure's ladder may end with "Which method fits?", problems generated from this node's template and its confusable siblings' (`procedures/mixed.ts`, `apps/server/src/procedures.ts`). None of the three writes a receipt.
- **Sound input (Phase 5).** Six lesson-only exercise types answered with a microphone, a MIDI keyboard or a voice. The browser (`apps/web/src/audio/`) sends what was measured, never a grade; code in `packages/core/src/audio/` grades it, and evidence that cannot be trusted is `ungradable`. What a device can do is kept per browser in the `devices` table (`apps/server/src/devices.ts`). The model and asset manager (`packages/core/src/assets/`, `apps/server/src/assets.ts`) downloads pinned, hash-checked files only when the learner agrees; nothing is in its manifest to download yet.
- **Pictures (Phase 5).** Two lesson-only exercise types, `draw_canvas` and `upload_critique` (`packages/core/src/media/`, `apps/web/src/canvas/`). A drawing is stored as strokes; code decides a marked-up picture, and anything else is judged from an image by a separate call (`answer.grade_image`, prompt 14). Uploads are identified by their bytes and re-encoded from pixels by `sharp` before anything is kept (`apps/server/src/media.ts`, table `media_assets`). The picture reaches the engine through the optional `images` field of a structured request (`packages/core/src/provider.ts`).
- **Wave 5 (16 Nov 2026).**
  - *Exams.* The server has a timer of its own (`createExamSweep` in `apps/server/src/exams.ts`, every 20 seconds and once at start) that hands in every sitting whose time and grace have passed, and queues its grading as a job. A timed sitting can be paused (two pauses, ten minutes in all, in the exam policy); every reader of the clock goes through `readExamClock` in `packages/core/src/exams/timing.ts`, and a paused sitting's question is not sent to the browser. Today follows the project after a passed exam and offers a new exam once after a result that was not a pass.
  - *Reviews in the form that was taught.* A review item may point at one of its lesson's own sound or picture check exercises (`source: 'exercise'`). `pickReviewItem` (`packages/core/src/lessons/reviewItem.ts`) asks it in two reviews of three and the typed item in the third; a sitting fixes what each card asks when it is planned. Who grades an answer is decided in one place for lessons and reviews, `apps/server/src/gradeAnswer.ts`. The planner counts such a card at its real length and plans a picture judged as an image only while an AI call is left for it today.
  - *A widget in an alternative explanation.* An entry of `alt_explanations` may hold a widget with no gate and no graded questions (`alternativeWidgetSchema` in `packages/core/src/widgets/schema.ts`). It adds no lesson steps; its state is kept per alternative on the `explain` step (`lessons/session.ts`).
- **Wave 6 (16 Nov 2026).**
  - *Sound and pictures in exams and transfer questions.* A level exam may hold sound-input and picture items for an idea its course teaches that way (`packages/core/src/exams/performance.ts`); a sound item names a written stand-in and a picture item carries its question in words, so an exam can be passed on any device. An answer that could not be measured is never a miss and never a pass: the sitting is deferred. A transfer question may be asked in the taught form (`packages/core/src/transfer/form.ts`, `nodes.transfer_item_json`).
  - *Placement by doing.* A placement item may hold, beside its typed question, the same thing asked by sound or by marking a picture (`packages/core/src/placement/items.ts`, `sound.ts`): only forms code grades with no AI call, and only when the device needs nothing more set up. An unmeasured answer has the outcome `unmeasured`, which the walk passes over (`placement/walk.ts`); the typed question is then asked for the same cell.
  - *Stroke-order practice.* `handwriting_stroke` (`packages/core/src/handwriting/`, `apps/web/src/handwriting/`): the learner writes a character stroke by stroke and code checks order, direction and place against stroke data that comes only from two pinned npm packages (Chinese, and Japanese kana and kanji). The server works the result out from the points itself. Lessons only.
  - *The later look-back.* Twenty hours after "Symbols and words", a two-minute recall with nothing shown again (`packages/core/src/profile/lookback.ts`, part `delayed` of `assessments`). It adds an early hint in words to "When to review" and changes no schedule.
  - Who grades any answer, in a lesson, a review, an exam, a transfer question or placement, is still decided in one file: `apps/server/src/gradeAnswer.ts`.

- **Wave 7 (18 Nov 2026).**
  - *Stroke order outside lessons.* The lesson's own `handwriting_stroke` check from memory can be asked again by a review card, in placement, in a level exam and in a transfer question (`packages/core/src/handwriting/`, and the review, placement, exam and transfer modules). No place has an answer field for a stroke, no place makes an AI call for one, and the server works every result out from the points. In an exam the way through for a learner who cannot draw is choosing each stroke in turn, which is for good once asked for and counts only when every stroke is right.
  - *A project handed in as pictures or as a program.* A capstone brief names how it is handed in (`packages/core/src/exams/handin.ts`, `deliverables.ts`): text as before, one to four pictures with a note, or a program written in the app's editor. The builder is offered only what the level teaches. Pictures go to the image grader together, read twice; a program is read as written work by the two blind graders, with the learner's own run in a field of its own and never as proof. The server never runs it. Routes and storage are in `apps/server/src/capstone.ts`; the page is `apps/web/src/pages/Project.tsx`.
  - *The engine's wording of a suggested change* (`profile.explain`): section 8.

- **Wave 8 (19 Nov 2026).**
  - *A quick check at the start of each unit* (stage B of placement; `packages/core/src/placement/`, `apps/server/src/unitChecks.ts`, table `unit_checks`, job `placement.pretest`). Code picks up to five of a unit's concepts where nothing they build on was new to the learner; `placement.items` is asked for node targets, and the questions are solved blind and reviewed. A right answer writes a `pretest` receipt and a review card with a light schedule, and the concept gets no lesson; a miss puts it first. The unit's lessons are not written while its check is waiting. A `pretest` receipt never counts towards mastery, and a concept whose review then goes wrong is taught after all.
  - *Exam and project loose ends* (`packages/core/src/exams/`, `apps/server/src/exams.ts`, `capstone.ts`). A grading job reserves exactly the calls it makes, and a job that makes none does not wait for the daily limit (`packages/core/src/jobs/runner.ts`: `reservedCalls: 0` means "none", never "unknown"). A written exam is sat once: leaving returns to the same sitting, and giving it up uses the exam up. A project's draft is kept in the project's own row (`exams.draft_json`) and never graded. A project can be in SQL, on tables copied from the level's own lessons whose sandbox check passed.
  - *A written "Need more information" check* (`profile.probe`): section 8.

- **Wave 9 (19 Nov 2026).**
  - *A gap below the level* (`packages/core/src/placement/gaps.ts`, `gapStore.ts`, `apps/server/src/levelGaps.ts`, table `level_gaps`, job `course.gap`, reference kind `gap_level`). A level's map lists what it takes for granted from the levels beneath it. A unit's quick check asks about such a statement, at most two of its five questions and first, once per statement in a course. A miss or "I don't know" has the earlier level mapped by one call; every concept of it is set aside (`retired`, reason `below_start`) but the ones the architect named for the statement and what each builds on directly; those get lessons in the earlier level, which stand before the unit, and the unit's own lessons wait until the last of them has been started. A level beneath the start has no exam and no project. The rule for a unit's own concepts now also looks at placement: a strand shown at the concept's level or above may be asked about whatever it builds on. The unit a course starts in has a check too (wave 10), when the course starts above its lowest level and that unit needs a statement: an ordinary `unit_checks` row that asks only about earlier levels, recognised by `standsBeside`, which holds nothing. `gapHold` is the one rule for a gap and a lesson: not written, and not started if already written, in the gap's unit and every later unit; a lesson under way carries on. Today picks the next lesson in course order and skips a held one. A gap can be dropped at any time (`dropPlannedGap`), which takes its unstarted lessons and their content out again.
  - *The reply to a "That's not right" note, and switching profile in one window*: sections 8 and 11.
  - *The owner's marks on the gold answers* (`packages/core/src/evals/ownerMarks.ts`, `ownerMarksStore.ts`, `apps/server/src/ownerMarks.ts`, the page `/settings/grader-check`). The grader audit compares the grader with gold grades that the same model family wrote. The page shows the person who runs this copy one gold answer at a time from a seeded sample of 24, and sends the gold grade and the grader's past grades only once the answer is marked. The marks are one file in the source folder, `evals/marks/owner-marks.jsonl`, written by the server and nothing else: this is the one route that writes into the source folder. `PACE_EVALS_DIR` and `PACE_OWNER_MARKS_DIR` say where (the browser tests set the second to a throwaway folder). It uses no profile, no table and no AI call. A copy with no `evals` folder shows one line.
  - *The `answers` journey of the real-engine check* (`scripts/real-check.ts`, `packages/core/src/evals/realCheck.ts`, `docs/REAL_CHECK.md`). Everything the `learner` journey has written is then answered through the app's own routes by a scripted learner who reads the stored keys: the first lesson, its reviews four days on, the written check, the unit check and the project. It records each receipt's kind, grade and grader. It was run twice with the real engine (19 Nov 2026, 34 and 31 calls, both passed). Everything in `scripts/` is type-checked by `pnpm typecheck` (`scripts/tsconfig.json`).

- **Wave 10 (20 Nov 2026).**
  - *A check before the starting unit, and the three designs of the written check*: above, and section 8.
  - *A project of several files* (`packages/core/src/exams/handinLimits.ts`, `handin.ts`, `apps/sandbox/`, `packages/core/src/code/protocol.ts`, `modules.ts`). A project that is a program can be up to 5 plainly named files, 4,000 characters in one and 5,400 over all, with one entry file, in Python, JavaScript, TypeScript, or as a page with style sheets; SQL stays one file. A brief asks for it with `capstone.deliverable.files` (names, entry first); the hand-in is `capstone_files` (`language`, `files[{ name, content }]`, `entry`, `run`) beside `capstone_code`; the draft (`exams.draft_json`) may hold `{ files, entry }`. Besides `run`, `warm`, `preview` and `hello`, the app may send the sandbox `run_project` (the entry file run with the others beside it, no tests) and `preview_project` (a page drawn with the style sheets it links, put in as text). Python writes the files to a folder of the worker's in-memory file system that comes first on `sys.path`; JavaScript and TypeScript evaluate the entry as an ES module with a loader that serves only the run's files, and run every pending job before the run ends. The shared one-file `run` is unchanged. The graders get every file under a line `===== File 1 of N: name =====`, and the app's own list of the files in `project_files`; still two `answer.grade` calls.
  - *Three more things the real-engine check can run* (`scripts/real-check.ts`, `packages/core/src/evals/realCheckExtras.ts`): the reply to a note (a step of `learner`), and the journeys `gap` and `pictures`. All three have since been run with the real engine (20 Nov 2026). A fourth, `sitting`, takes a level exam through the app's routes and has it graded; it was run with the real engine on 21 Nov 2026 and passed.
  - *A lesson that a change of plan removes takes its written content with it* (`packages/core/src/replan/apply.ts`), so the profile's export can still be read back in.

Of waves 9 and 10 only the answers journey has been run with the real AI engine; waves 7 and 8 were run in part (`docs/REAL_CHECK.md`). Nothing in Phase 5 has been tried on a real device (`docs/STATUS.md`).

## Added in Phase 6 (wave 11, 21 Nov 2026)

Five parts, each built and tested in Demo mode only. `docs/STATUS.md` sums up each; `docs/DECISIONS.md` has one dated entry per part. Three migrations: `0031` (`course_imports`), `0032` (`remote_access`, `paired_devices`, both installation-level and never exported), `0033` (`skill_materials`, `material_passages`, `skills.material_revision`, `nodes.sources_json`).

### The installed app (Part 6a)

- **Two processes.** The shell (`apps/desktop/src/main.ts`, Electron main) and the server (the same code, built into one file, `resources/pace/server/main.mjs`, and run by the Node runtime inside the package, `resources/pace/node/node.exe`). `apps/server/src/layout.ts` says where the web app, the sandbox, the prompts, the migrations and the version are found: in the repo as before, or under `PACE_RESOURCES`. `apps/desktop/scripts/stage.mjs` lays the package out and stops the build if the built server would look up a package by name that is not beside it.
- **Start and stop.** A health check first (an answering PACE server is used, never doubled); then the server is started with an IPC channel, `PACE_RESOURCES`, the ports, `PACE_HOME` and `PACE_DESKTOP_KEY`. Stop: `shutdown` over IPC, a wait, force after 8 s; if the shell dies the channel closes and the server stops by itself. Started by the shell, the server has no idle timer. One copy at a time (Electron's lock under `<data folder>\desktop-window`).
- **The shell's window:** no Node integration, context isolation, Chromium's sandbox, no preload; navigation only within the app's origin; new windows denied; other links go to the system browser; every request that is not to the app's or the sandbox's origin is refused; permissions (audio capture, MIDI, clipboard write, full screen) only to the app's origin; spell-check off (`apps/desktop/src/navigation.ts`, `main.ts`).
- **The shell's key:** 32 random bytes per start, handed to the server in its environment and removed from it at once, compared in constant time. `POST /api/desktop/poll` answers 404 without it (`apps/server/src/desktop.ts`). In the package `PACE_DEV`, `PACE_TEST_CLOCK`, the folder overrides and `NODE_OPTIONS` are stripped from the server's environment (`apps/desktop/src/layout.ts`).
- **Reminders.** The rule is in `packages/core/src/reminders` (its five steps are in that file's header): the server decides whether one is due, the shell asks every 20 seconds and shows what it is handed. Routes: `GET`/`PUT /api/desktop/settings`, `POST /api/desktop/reminder/sample`, `POST /api/desktop/poll`. State outside the database: `desktop.json` in the data folder (`keepRunning`, the last settled day per profile) and `desktop-window/` (the window's Chromium profile and `window.json`).
- **PDF reading in the package.** `pdfjs-dist` is used by `pdfChild.mjs`, which the server starts to read a PDF (`apps/server/src/pdfText.ts`); `stage.mjs` puts it beside the server.

### PACE on the owner's other devices (Part 6b)

- **A request is first sorted by the listener it arrived on,** never by a header. At the app's own port everything is as before, and a request that carries a forwarding header (`X-Forwarded-*`, `Forwarded`, `Tailscale-*`) is refused. While "Use PACE on my other devices" is on, `main.ts` opens a second listener on `127.0.0.1` (port 5319, `PACE_REMOTE_PORT`), the remote door, for the owner's `tailscale serve` command to forward to. The app never runs a Tailscale command that changes anything; it reads `tailscale serve status --json`.
- **At the remote door** (`remoteGuard`, `apps/server/src/remote.ts`): the setting on and an address set; no Funnel mark; the exact `Host`; the exact `Origin` when sent; `Sec-Fetch-Site` `same-origin` or `none` (a followed link gets the pairing page); then the device's cookie. An unpaired device gets the pairing page and two calls, nothing of the app. A paired one goes on, minus `REMOTE_LOCAL_ONLY`, with `Cache-Control: no-store` on API answers.
- **Pairing** (`packages/core/src/remote/index.ts`): an eight-digit code shown only in the window at the computer, five minutes, one use, five wrong tries cancel it, fifteen pause pairing. **Device credential:** the cookie `__Host-pace-device` (only its hash is stored, in `paired_devices`) and a per-start HMAC token of its own, never the computer's token.
- **What stays at the computer** (`REMOTE_LOCAL_ONLY`): the settings of this feature, `PUT /api/engine/config`, the code-check queue, the backup routes, a sample reminder and the shell's poll, the test hooks. A route added later that takes a folder, a file path or a program belongs in that list.
- **Code on a device:** no sandbox address and `frame-src 'none'`; a code or SQL answer may be `postponed` ("left for the computer"), which is ungradable and never counts (`packages/core/src/code/grade.ts`, `lessons/session.ts`).
- **The token, honestly, once more:** a plain TCP forward of the app's own port cannot be told from a local program by its headers. It no longer gets the token without that start's launch secret. The settings page warns when Tailscale shows one.

### A course taught from the learner's own material (Part 6c)

- **Tables and files.** `skill_materials`, `material_passages`; a file's bytes in `<data folder>\media\materials\<profile>\<id>.<ext>`, named by the row, never by the learner. Code: `packages/core/src/material/` (`text.ts` reading and cutting, `select.ts` choosing, `checks.ts`, `store.ts`, `limits.ts`), `apps/server/src/materials.ts` (routes, storage, sweep), `apps/server/src/pdfText.ts` (starts `pdfChild.ts`: PDF.js, text only, in a process of its own, 30 s, 1 GB, `isEvalSupported: false`, nothing drawn or fetched). Routes: `GET`/`POST /api/skills/:id/materials`, `POST …/materials/uploads`, `GET`/`DELETE …/materials/:materialId`.
- **Material is data.** It travels in one field, `grounding`, of four kinds of call (outline, level, lesson, the lesson's review); no prompt, grader or blind solver gets it. Code chooses the passages (the ones the plan named for the lesson's concepts, then BM25 word matching, 10,000 characters at most): no AI call searches, and no call is added. The file type is decided by bytes; characters that cannot be seen are stripped.
- **Tasks.** `AiTask.postValidate` now also receives the call's own input, so the checks judge a reply against what the call was given. `course.map` and `lesson.build` add `skills.material_revision` to their revision. The outline carries `basis` on every unit; a level's nodes carry `sources` (`nodes.sources_json`).
- **Lessons.** With grounding, `checkLesson` also runs `checkGrounding` (every explanation names given passages or `model_knowledge`; no run of more than 40 copied words); the version records what it was given (`verification.grounding`), the review gets the same passages from that record, the lesson page shows where each explanation comes from.

### A course as a file, and backups (Part 6d)

- **A course file** (`packages/core/src/portability/courseFile.ts`) is task outputs, not rows (`format: 'pace-course'`, `formatVersion: 1`). `COURSE_TABLE_SIDES` says for every table whether anything of it is in the file; a table missing from it is a type error. Import (`importCourse`) replays the file through `teachabilityTask`, `courseOutlineTask`, `courseLevelTask`, `planLessons`, `checkLesson`, `checkExamBuild` and `checkTransferBody` in one transaction with new ids, and refuses the whole file if anything fails. Export trial-imports its own document in a rolled-back transaction and hands out the copy the parsers kept. Imported versions carry `verification.imported`; `course_imports` marks the skill. Lessons with code go through the code-check queue before they are offered (`settleImportedLessons`). Limit 20 MiB.
- **A course written from material leaves the material behind:** the outline's `basis` marks and warnings, each lesson's passage pointers, disagreement notes and warnings are removed in `gather()`; the export says how many such lessons the file holds (`lessonsFromMaterial`).
- **Automatic backups** (`apps/server/src/backups.ts`): settings and the list of written files in `<data folder>\backups.json`; started from `main.ts`; one profile export per profile. A file is removed only if it is on that list, in the folder in use, has the feature's name pattern, is a plain file and has the recorded SHA-256. The routes answer only a window on this computer (`fromThisComputer`, and `REMOTE_LOCAL_ONLY`).

### A line on Today about the engine (Part 6e)

`engineProblem` (`packages/core/src/engineNotice.ts`, browser entry `@pace/core/engine-notice`) decides what to say from the engine's status, the plan's pause and `EngineStatusDto.lastCallRefused` (the latest Claude Code call could not be started at all). `apps/web/src/pages/EngineNotice.tsx` shows it.

**A rule for the web app that this phase found the slow way:** `apps/web` takes only types from `@pace/core`. Running code for the browser comes through a subpath entry in `packages/core/package.json` (`./widgets`, `./project`, `./engine-notice`, `./remote`); otherwise the app builds and shows a blank page. `apps/web/src/imports.test.ts` enforces it.

## Export and import of a profile

`packages/core/src/portability/index.ts` exports every row a profile owns (found by walking foreign keys from the `profiles` row) as one JSON document, with a Markdown summary, and restores such a document in one transaction after checking that every row belongs to the file's own profile. Every table is classified there as profile or installation data; a test fails for an unclassified table. The routes are in `apps/server/src/portability.ts` (`docs/DECISIONS.md`, part 2g).

**A file from an older version of the app** names the migration it was written at. `broughtUpToDate` (`apps/server/src/portability.ts`) hands its rows to `upgradeRows` (`packages/db/src/upgrade.ts`): a scratch database in memory is migrated to the file's version, the rows are put in (table and column names are only compared with the scratch database's own; values are bound), the remaining migrations run over them, and the rows are read back. The result goes through the same checks as a file of this version. Nothing in it is specific to one migration, so a later migration is covered by itself. A file from a newer version is refused. Automatic backups are profile exports, so this is also what keeps a backup readable after an update.

## 14. What is not built

From `docs/STATUS.md` and the sections above:

- **Phase 1 left:** a full benchmark run and judge scores; the acceptance check on three subjects; the owner's marking of the gold sample (the page is built); mapping the level beneath the start when placement put a strand there, and taking a level beneath the start by choice. (Stage B, mapping an earlier level for a gap below it, and a check before the unit a course starts in are built.) (The tutor in review sittings, its notes and all of its tools are built.)
- **Phase 2 left:** two designs of `profile.probe` that could not be made fair, `chunk_check` and a written `calibration_set` (three designs are built). (The later look-back, `profile.explain` and the reply to a "That's not right" note are built.)
- **Phases 3 to 5 left:** real-engine runs of everything built in them, and the owner's device tests; stroke data for Korean, the camera, local speech engines and neural voices; sound input in the capstone (closed on purpose: no recording of a voice is stored). Interactive widgets, extended procedure practice, exams and capstones, transfer questions, the retention dashboard, the code sandbox, music, sound input, the drawing canvas and picture uploads are built (the section above).
- **Phase 6 left:** MCP mode and grounding packs. (The API engines, phone access through Tailscale and the installed app are built.)
