# 12. Privacy, security and wellbeing

## 12.1 Network boundary

- The server binds to **`127.0.0.1` only**. LAN and phone access are deferred to Phase 6 (opt-in, with a passcode and HTTPS).
- **Per-session token:** every API call needs a per-session token header. The token is issued to the app window at load, and the server keeps it only in memory.
- **DNS rebinding:** validate the `Origin` and `Host` headers on every request. No CORS for any other origin, including the sandbox.
- **What leaves the machine:** only what the Claude Code adapter sends to Anthropic. Every request and response can be inspected, with the retention rules below.

## 12.2 The AI engine and credentials

- **Credentials:** the app never asks for, reads, copies or stores Claude credentials. It only runs the owner's installed `claude` (DECISIONS §2.1).
- **Untrusted text:** prompt text and learner text go to the child process through files in a per-call temp folder, or through stdin. **Never** through command-line arguments. Spawn the process with an argument array, never through a shell.
- **Isolation:** `--safe-mode` and `--tools ""`, so the background calls can't use the owner's tools, files, skills, hooks or MCP servers.
- **Bring your own engine:** the Claude Code adapter is for each person's own use of their own sign-in (D3, revised 18 Dec 2026). The other choices are their own Anthropic API key or an OpenAI-compatible service. PACE ships with no key.

## 12.3 Logs, media and deletion

- **Logging calls:** `ai_call_log` stores request and response bodies as files, referenced by hash. **Media is never inlined:** recordings, images and uploads appear in logs as references to `media_assets`.
- **Retention setting:** "Keep recordings" is off by default. When it's off, a recording is deleted once it has been graded, along with any log body that contains its transcript. The log keeps a "[recording deleted]" marker.
- **Log retention:** call bodies are kept for 30 days by default (configurable). Metadata (task, model, usage, duration) is kept indefinitely.
- **Deleting a profile:**
  1. Cancel its jobs first, then block late writes. A job that finishes after deletion has nowhere to write.
  2. Delete every row and file for that profile, including logs, media, the app window's caches for it, and eval cases derived from its reports.
- **Telling the owner what can't be deleted:** the app can't delete copies that Anthropic retains under the owner's Claude plan terms. The privacy screen says so.
- **Eval cases from "Report a problem"** never include the learner's own text unless they tick "include my answer".

## 12.4 Safe rendering of generated content

**Every model-written string is untrusted.** How each kind is rendered:

| Content | Rule |
|---|---|
| Markdown | `react-markdown` plus `rehype-sanitize` with a strict schema: no raw HTML, `javascript:` and `data:` links stripped, and external links only from the allowlist (others become plain text plus a search suggestion) |
| Mermaid | `securityLevel: 'strict'`, `htmlLabels: false`. Rendered on demand. Size-capped (≤ 200 nodes) |
| KaTeX | `trust: false`, `strict: 'warn'`, `maxExpand` limited |
| SVG | Sanitized with DOMPurify's SVG profile. Prefer rendering as an `<img src="data:image/svg+xml…">`, where scripts never run. No external references |
| ABC notation | Parsed by abcjs. The text is never treated as HTML |
| Widgets | JSON params validated by Zod and rendered by our own components. **No model-written HTML, CSS or JS ever runs on the app origin** |
| Code | Shown in CodeMirror as text. Run only in the sandbox (spec/10 §10.5) |
| Tool calls (tutor) | Arguments validated by Zod. Size-capped. They may only create things the learner can see and undo (a widget, a review item, an observation). **No tool can change mastery, scope or settings** |

**Prompt injection:** learner answers, uploads and grounding excerpts are passed to the model as **data**, inside clearly delimited JSON fields. The shared principles tell every task to treat them as content, never as instructions. **Any state change a model output implies** (mastery, scope, a trait value) **is decided by code rules, never by the model's say-so.**

## 12.5 Third-party license policy

- **No GPL or AGPL code or data** in the repository or the build output. GPL components (espeak-ng-based voices, webR, Exercism test-runner images) may only be optional, opt-in downloads or containers the owner installs.
- **Separate folders:** data under LGPL, MPL (used unmodified), Arphic or CC BY-SA lives in separate folders, each with its license text.
- **Notices:** maintain `THIRD_PARTY_NOTICES.md`, generated from `pnpm licenses list` and extended by hand with bundled assets, models and data, plus a `LICENSES/` folder. Show attributions on the Credits screen. Anything ported from the plugin keeps its MIT notice.
- **Never bundle** non-commercial or unlicensed material. Link to it instead.
- **The license check (`pnpm run ci`)** fails on GPL, AGPL, non-commercial or unknown licenses in the bundle. **An unknown license fails closed.**

## 12.6 Supply chain and code boundaries

- **Dependencies:** install only vetted packages (spec/03). Commit the lockfile. Run `pnpm audit` before a release.
- **A network-free core:** `packages/core` may not import network or process modules. ESLint `no-restricted-imports` and `no-restricted-globals` cover `fetch`, `WebSocket`, `node:http(s)`, `node:net`, `node:child_process`, `eval`, `Function` and dynamic `import()`. A test enforces it, adapted from the plugin's self-test. Only `packages/ai` (the adapters) and `apps/server` may touch the network or spawn processes.
- **The reference clone** in `_reference/` is gitignored and never imported.

## 12.7 Wellbeing

- **No dark patterns:**
  - no streaks, XP or badges;
  - no wall of overdue reviews (amnesty after a break, spec/09 §9.9);
  - breaks are encouraged when accuracy drops past the planned session length;
  - late-night nudges are gentle, and off by default after 22:00.
- **Distress:** if the learner expresses distress, the tutor responds briefly and warmly, suggests a break, and does not act as a therapist.
- **Scope:** the teachability scope and guardrails apply everywhere, including the tutor.
