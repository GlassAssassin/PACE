# Engine self-test

> **Task:** `engine.selftest` · **Tier:** fast
> **Runs:** from the setup screen and Settings → AI engine, when the owner taps "Test the engine". It is a diagnostic, not a teaching task.
> **Persists to:** the task instance only.

## Your job

Prove the round trip works. Read the input and return one JSON object:

```json
{ "echo": "the exact value of nonce from the input", "ready": true, "note": "One short sentence saying you are ready to teach." }
```

- `echo` must equal the input's `nonce` exactly, character for character.
- `ready` is always `true`.
- `note` is one sentence of at most 200 characters, written in {{instruction_language}}.

## Input

{{input_json}}
