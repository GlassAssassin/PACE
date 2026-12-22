# 4. Architecture

```
 App window (apps/web) ──REST/SSE──► apps/server (127.0.0.1:5317) ──► packages/core ──► packages/db (SQLite + media)
        │                                   │
        │ postMessage (validated)           ├──► packages/ai ──► Claude Code adapter ──► `claude -p` child process
        ▼                                   │                   └─► mock provider (Demo mode, all tests)
 Sandbox origin (127.0.0.1:5318)            └──► job runner (background tasks, verification queue)
 static files only: code runners
```

- **One process owns the database:** `apps/server`. Nothing else writes to SQLite.
- **The browser never calls the AI.** Only the server runs `claude`.
- **Generated or learner code runs only on the sandbox origin** (spec/10 §10.5, DECISIONS D12).

## 4.1 ProviderAdapter

```ts
interface ProviderAdapter {
  id: "claude_code" | "mock" | "anthropic_api" | "openai_api" | "google_api" | "openai_compatible";
  status(): Promise<{ ready: boolean; detail: string; version?: string }>;   // shown on the setup screen
  runStructured(req: {
    tier: Tier; systemPrompt: string; inputJson: string;                       // never on argv
    jsonSchema: object; timeoutMs: number; signal: AbortSignal;
  }): Promise<{ output: unknown; usage: Usage; model: string; durationMs: number; raw: unknown }>;
  streamChat(req: { tier: Tier; systemPrompt: string; history: ChatTurn[];
    tools: ToolDef[]; signal: AbortSignal }): AsyncIterable<ChatEvent>;       // the tutor
}
type Tier = "deep" | "standard" | "fast";
```

## 4.2 The Claude Code adapter

This implements DECISIONS §2.1, which records the verified flags.

- **Detection:**
  - Find `claude` on PATH, or at a configured path.
  - Read `claude --version`.
  - Check sign-in with a tiny structured call when the app starts, cached for 10 minutes. The setup screen explains how to install Claude Code and sign in. **The app never handles credentials.**
- **Each call:**
  - Create a fresh temp folder (the working directory).
  - Write the rendered system prompt to a file in it.
  - Spawn `claude` with an argument array (no shell). The flags are fixed: `-p --safe-mode --tools "" --no-session-persistence --output-format json --json-schema <schema> --system-prompt-file <file>`, plus `--model <alias>` from the tier map.
  - Pipe the input JSON to stdin.
  - Kill the process on timeout or cancellation (default timeouts: 120 s for `fast` and `standard`, 600 s for `deep`).
  - Delete the temp folder afterwards.
- **Results:**
  - Parse stdout as JSON. On success, take `structured_output`.
  - Record `usage`, `modelUsage`, `duration_ms` and `session_id` in `ai_call_log`.
  - `is_error`, a non-zero exit or unparseable output is an adapter error, kept separate from a schema error.
- **Rate limits:** if the result reports a usage or rate limit, pause the job queue, show "Claude usage limit reached; background work resumes at …" when a reset time is given, and keep the app usable for everything that needs no AI: reviews of existing items, published lessons and the dashboard.
- **Tutor streaming:** `--input-format stream-json --output-format stream-json`, with one child process per open tutor thread, closed after 10 idle minutes.
  - **Tutor tools** use the text protocol in DECISIONS §2.17, because native tools are disabled: the model writes `<tool name="…">{json}</tool>`, the app validates and runs it, and tools that return a result end the turn, which continues with a `<tool_result>` message.
  - The **streamed text is buffered** sentence by sentence for the leak filter, and tool tags are stripped before display (spec/09 §9.10).
  - **Phase 0 proves this end to end:** a streamed reply, a `run_check` round trip with a result continuation, and cancellation mid-reply. Check the exact stream-json message format against `claude --help` and the docs, and record it.
  - **Fallback:** a non-streaming call per turn using `--resume <session_id>`, with the same tag protocol.
- **Tier map** (an editable config file): `deep → opus`, `standard → sonnet`, `fast → haiku`, with optional `--effort` per tier. The owner can point every tier at one model.

## 4.3 Task registry

Every AI operation is a typed task (the list is in DECISIONS §2.2):

```ts
interface AiTask<I, O> {
  id: TaskId;                         // e.g. "lesson.build"
  promptFile: string;                 // e.g. "08_lesson_builder.md"
  tier: Tier;
  schemaVersion: number;
  buildInput(ctx: TaskContext): Promise<I>;           // gathers DB data → JSON payload (plus the envelope)
  outputSchema: z.ZodType<O>;                         // exported as JSON Schema for --json-schema
  postValidate?(ctx: TaskContext, out: O): Issue[];   // references, graph acyclicity, catalog membership…
  onResult(tx: Tx, ctx: TaskContext, out: O): void;   // persists INSIDE one transaction
  background?: boolean;
}
```

The tutor (`tutor.chat`) is **not** an `AiTask`. It is a conversation with tools (spec/09 §9.10).

## 4.4 Prompt loading

- Prompts are Markdown with `{{placeholder}}` slots.
- **Shared placeholders:** `{{app_name}}`, `{{instruction_language}}`, `{{today}}`.
- **The rendered system prompt** = `00_shared_principles.md` + the task prompt. With the Claude Code adapter, the task's input JSON travels on **stdin as the user message**, and the loader replaces `{{input_json}}` with the fixed sentence "The input JSON is the user message." The mock and API adapters may inline it instead. Either way the input arrives as delimited data, never as instructions.
- **Version hash:** store a hash of the rendered prompt templates on every output and every `ai_call_log` row. The grader's identity is provider + model + grader-prompt hash (spec/14 §14.4).
- **Prompt editor:** Settings → Advanced → Prompts lets the owner view and edit prompts locally, with "reset to default". Editing the grader prompt marks the grader audit stale.

## 4.5 Task instances, envelopes and commits


- **Creating an instance:** every task run creates a `task_instances` row: `task_id`, `profile_id`, `ref` (the resource it acts on), `input_revision` (the resource's revision when input was built), `prompt_version`, `schema_version`, `status` (`queued | running | succeeded | failed | cancelled | stale`) and `idempotency_key`.
- **The input envelope** carries these fields (DECISIONS §2.3).
- **Validation loop:** validate with Zod, then `postValidate`. On failure, repair up to 2 times by re-calling with the validation errors appended. After that the instance is `failed`, with the errors kept.
- **Committing:** **in one transaction:**
  1. Re-read the resource's current revision.
  2. If it changed since the input was built, mark the instance `stale` and stop.
  3. If the instance is `cancelled`, stop.
  4. Otherwise write the result and related state, and mark the instance `succeeded`.
  5. A second commit with the same idempotency key is a no-op.
- **Mapping IDs:** model-written IDs (`n12`, `e3`) map to database ULIDs through a per-resource key table, so every reference stays stable across regenerations.

## 4.6 The job runner

- Background tasks (course map, lesson building, verification, replanning, benchmark runs) are `generation_jobs` with named stages, progress over SSE, resume after a restart, and cancellation checkpoints between calls. A call that has already been sent finishes, but its result is discarded.
- **Concurrency:** at most 2 Claude calls at once, configurable.
- **Priority:**
  1. what the learner is waiting on;
  2. the lesson after the current one;
  3. verification;
  4. everything else.
- **Usage budget** (DECISIONS D13):
  - A configurable daily cap on background calls, in calls and in output tokens.
  - Each job reserves its expected calls before it starts, including verification and repair allowance.
  - Retries are bounded: at most 2 repairs, and at most 1 regeneration after a failed verification. After that the job fails visibly.
  - The Usage screen shows calls, tokens and time per task and per day.
- **Generating ahead:** keep the current lesson and the next one generated. Never generate more than one unit ahead. Unstarted drafts may be invalidated by replanning (spec/09 §9.11).

## 4.7 Content lifecycle and the verification queue

The states are in DECISIONS §2.13.

- **`checked` (in code):**
  - schema validity;
  - references resolve;
  - the `requires` graph has no cycles;
  - catalog membership (exercise types, widgets, capabilities);
  - deterministic checks: `tonal` recomputation, math-evaluator checks, ABC parsing, answer-key presence;
  - no hint contains the answer (a normalized string check);
  - URLs only from the allowlist;
  - probe and rubric fairness (spec/09 §9.6).
- **`verified`:**
  1. **Solve:** a fresh `content.verify` call with `mode: "solve"`. Its input is a **whitelist** built by code: for each keyed item, only its ID, type, prompt, the options the learner would see, the stimulus assets needed to answer, and the skill and level names. No claims, rubrics, teaching text, worked examples, hints, keys, explanations or tool results. It returns the verifier's own answers.
  2. **Compare:** code compares those answers with the keys: exact matching for deterministic types, `needs_judgment` for free text.
  3. **Review:** a second fresh call with `mode: "review"` gets the full content, the solutions and the comparison. It returns a verdict and ID-keyed patches.
  4. **After any patch:** run the `checked` stage again, then **one more `review` call on the patched final version.** A patch that breaks a passing check is rejected. If the re-review doesn't pass, the content is regenerated once; after that, the job fails visibly.
  5. **Publish:** only a version whose final text passed `review` is published.
- **Code-bearing content** (Phase 4) also goes through the **browser verification queue.** An open app window loads a hidden sandbox frame and runs the tests, including mutation checks (spec/14 §14.5). Until then the content stays `pending_verification` and is not served.
- **This covers every generated graded thing,** not just lessons: placement items, "Need more information" items, review items and replacement items after "Report a problem".

## 4.8 Later adapters (Phase 6)

- **API adapters** implement the same interface through the Vercel AI SDK 7: `generateText` with `Output.object({ schema })` for tasks, and `streamText` with tools for the tutor. They add cost estimates from a bundled price snapshot and an optional monthly cap.
- **MCP mode** is an alternative way for a chat client to drive the same task registry. The original design used envelopes through tools, a thin stdio proxy to the server and chunked submission.
