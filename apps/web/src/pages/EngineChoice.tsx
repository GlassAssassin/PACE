// Settings → AI engine: which engine PACE uses, and each engine's own settings. API keys are typed here,
// sent once to the server on this computer, and never shown again: the page only learns whether one is set.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { EngineConfigDto, EngineStatusDto } from '@pace/core';

type AdapterId = EngineConfigDto['adapter'];
import { api } from '../api';
import { Badge, Button, Field, Input, Notice, Segmented } from '../ui';

export const ENGINE_NAME: Record<AdapterId, string> = {
  none: 'No engine',
  claude_code: 'Claude Code',
  anthropic_api: 'Anthropic API',
  openai_compatible: 'OpenAI-compatible service',
  mock: 'Demo mode',
};

/** The engine to go back to when Demo mode is turned off, or none: then PACE asks. Kept in this browser only. */
const LAST_ENGINE = 'pace.lastEngine';
export function lastRealEngine(): AdapterId {
  const saved = typeof localStorage === 'undefined' ? null : localStorage.getItem(LAST_ENGINE);
  return saved === 'claude_code' || saved === 'anthropic_api' || saved === 'openai_compatible' ? saved : 'none';
}
export function rememberEngine(adapter: AdapterId): void {
  if (adapter !== 'mock' && adapter !== 'none' && typeof localStorage !== 'undefined') localStorage.setItem(LAST_ENGINE, adapter);
}

const TIER_LABEL = { deep: 'Course and lesson writing', standard: 'Grading and tutoring', fast: 'Quick checks' } as const;
const TIERS = ['deep', 'standard', 'fast'] as const;

/** Common services. Each is only a starting address: the owner can type any other. */
const PRESETS: Array<{ name: string; url: string; note: string }> = [
  { name: 'OpenAI', url: 'https://api.openai.com/v1', note: 'Needs an OpenAI API key.' },
  { name: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', note: 'Needs a Gemini API key.' },
  { name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', note: 'One key for many models, some free.' },
  { name: 'Groq', url: 'https://api.groq.com/openai/v1', note: 'Needs a Groq API key.' },
  { name: 'Ollama', url: 'http://localhost:11434/v1', note: 'Free models on this computer. No key.' },
  { name: 'LM Studio', url: 'http://localhost:1234/v1', note: 'Free models on this computer. No key.' },
];

function KeyField({ engine, status, optional, address }: { engine: 'anthropic_api' | 'openai_compatible'; status: EngineStatusDto; optional?: boolean; address?: string | null }) {
  const qc = useQueryClient();
  const [typed, setTyped] = useState('');
  const set = useMutation({
    mutationFn: (key: string | null) => api.setEngineKey(engine, key, address),
    onSuccess: (data) => {
      qc.setQueryData(['engine'], data);
      setTyped('');
    },
  });
  const stored = status.keys?.[engine] ?? false;
  const elsewhere = engine === 'openai_compatible' && (status.keys?.openaiKeyElsewhere ?? false);
  const sealed = status.keys?.protection === 'dpapi';
  return (
    <div className="space-y-2">
      <Field label={optional ? 'API key (if the service needs one)' : 'API key'} hint="Stored only on this computer. It is never shown again, sent to a paired device, or put in a backup.">
        <Input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={typed}
          placeholder={stored ? 'A key is stored. Type a new one to replace it.' : 'Paste the key'}
          onChange={(e) => setTyped(e.target.value)}
          data-testid={`key-${engine}`}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => set.mutate(typed)} disabled={set.isPending || typed.trim().length === 0}>
          Save key
        </Button>
        {stored && (
          <Button size="sm" onClick={() => set.mutate(null)} disabled={set.isPending}>
            Remove key
          </Button>
        )}
        {stored ? (
          <Badge tone="ok">{sealed ? 'Key stored, sealed by Windows for your account' : 'Key stored'}</Badge>
        ) : elsewhere ? (
          <Badge tone="warn">The stored key is for another service. Save a key for this address; the old one is never sent here.</Badge>
        ) : (
          <Badge tone="neutral">No key stored</Badge>
        )}
      </div>
      {stored && !sealed && <p className="text-sm text-muted">On this system the key is stored in a file only your user account can read, but it is not encrypted.</p>}
      {set.isError && <Notice tone="danger">{(set.error as Error).message}</Notice>}
    </div>
  );
}

interface ChoiceProps {
  draft: EngineConfigDto;
  setDraft: (d: EngineConfigDto) => void;
  status: EngineStatusDto;
}

/** Settings: every engine and everything about it. */
export function EngineChoice({ draft, setDraft, status }: ChoiceProps) {
  const choice = draft.adapter === 'mock' ? lastRealEngine() : draft.adapter;
  return (
    <div className="space-y-4">
      <Segmented
        label="Which AI engine"
        value={choice}
        onChange={(adapter) => setDraft({ ...draft, adapter })}
        options={[
          { value: 'claude_code', label: 'Claude Code', hint: 'Your own installed Claude Code' },
          { value: 'anthropic_api', label: 'Anthropic API', hint: 'Your own Anthropic API key' },
          { value: 'openai_compatible', label: 'OpenAI-compatible', hint: 'ChatGPT, Gemini, OpenRouter, Groq, Ollama, LM Studio…' },
        ]}
      />
      {draft.adapter === 'mock' && <p className="text-sm text-muted">Demo mode is on. Choosing an engine above and saving turns it off.</p>}
      {draft.adapter === 'none' && <p className="text-sm text-muted">No engine is chosen yet. Pick one above, then save.</p>}
      <EngineFields choice={choice} draft={draft} setDraft={setDraft} status={status} />
    </div>
  );
}

/** What each engine is, for someone choosing for the first time. No order of preference, and none picked beforehand. */
const CHOICES: Array<{ value: AdapterId; text: string }> = [
  { value: 'claude_code', text: 'The Claude Code you installed and signed in to on this computer. Counts against your own Claude plan.' },
  { value: 'anthropic_api', text: 'Your own Anthropic API key. Anthropic bills you for what you use.' },
  { value: 'openai_compatible', text: 'ChatGPT’s models, Gemini, OpenRouter, Groq and others with your own key, or free models on this computer.' },
];

/** The first run asks here which engine to use. Nothing is run or looked for until the owner has chosen. */
export function EngineSetup({ status, onDone }: { status: EngineStatusDto; onDone: () => void }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<EngineConfigDto>({ ...status.config, adapter: status.config.adapter === 'mock' ? 'none' : status.config.adapter });
  const save = useMutation({
    mutationFn: () => api.saveEngineConfig(draft),
    onSuccess: (data) => {
      rememberEngine(data.config.adapter);
      qc.setQueryData(['engine'], data);
      onDone();
    },
  });
  const openai = draft.apiEngines;
  const missing =
    draft.adapter === 'anthropic_api' && !status.keys?.anthropic_api
      ? 'Save your API key first.'
      : draft.adapter === 'openai_compatible' && !(openai.openaiBaseUrl && TIERS.every((t) => openai.openaiModels[t].trim()))
        ? 'Fill in the address and the three model names first.'
        : null;
  return (
    <div className="space-y-4" data-testid="engine-setup">
      <p className="text-muted">PACE has no AI of its own. Choose the one it should use to write lessons and grade answers. You can change it later in Settings.</p>
      <fieldset className="space-y-2">
        <legend className="sr-only">Which AI engine</legend>
        {CHOICES.map(({ value, text }) => (
          <label
            key={value}
            className={`flex cursor-pointer gap-3 rounded-2xl border p-3.5 transition-colors ${draft.adapter === value ? 'border-accent bg-accent-soft' : 'border-line hover:bg-sunken'}`}
          >
            <input type="radio" name="engine" className="mt-1 size-4 shrink-0" value={value} checked={draft.adapter === value} onChange={() => setDraft({ ...draft, adapter: value })} />
            <span>
              <span className="block font-semibold">{ENGINE_NAME[value]}</span>
              <span className="block text-sm text-muted">{text}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <EngineFields choice={draft.adapter} draft={draft} setDraft={setDraft} status={status} basic />
      {save.isError && <Notice tone="danger">{(save.error as Error).message}</Notice>}
      {draft.adapter !== 'none' && (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" onClick={() => save.mutate()} disabled={save.isPending || missing !== null} data-testid="use-engine">
            Use {ENGINE_NAME[draft.adapter]}
          </Button>
          {missing && <span className="text-sm text-muted">{missing}</span>}
        </div>
      )}
    </div>
  );
}

/** One engine's own settings. `basic`: only what it cannot do without, in one column. */
function EngineFields({ choice, draft, setDraft, status, basic = false }: ChoiceProps & { choice: AdapterId; basic?: boolean }) {
  const engines = draft.apiEngines;
  const setEngines = (next: Partial<EngineConfigDto['apiEngines']>) => setDraft({ ...draft, apiEngines: { ...engines, ...next } });
  return (
    <>
      {choice === 'claude_code' && (
        <div className="space-y-4" data-testid="engine-claude-code">
          <p className="text-sm text-muted">
            PACE runs the Claude Code already installed on this computer, signed in to your own Claude plan. It is meant for your own personal use: check Anthropic’s terms for your plan.
            {!basic && (
              <>
                {' '}
                Each kind of work uses a model alias Claude Code understands (for example <code>opus</code>, <code>sonnet</code>, <code>haiku</code>), or <code>default</code>.
              </>
            )}
          </p>
          {!basic && (
            <div className="grid gap-4 sm:grid-cols-3">
              {TIERS.map((tier) => (
                <Field key={tier} label={TIER_LABEL[tier]}>
                  <Input value={draft.tierMap[tier]} onChange={(e) => setDraft({ ...draft, tierMap: { ...draft.tierMap, [tier]: e.target.value } })} />
                </Field>
              ))}
            </div>
          )}
          {!basic && (
            <Field label="Path to Claude Code" hint="Leave empty to find it automatically.">
              <Input value={draft.claudePath ?? ''} placeholder="Found automatically" onChange={(e) => setDraft({ ...draft, claudePath: e.target.value.trim() || null })} />
            </Field>
          )}
        </div>
      )}

      {choice === 'anthropic_api' && (
        <div className="space-y-4" data-testid="engine-anthropic-api">
          <p className="text-sm text-muted">
            Calls go straight to Anthropic’s API with your own key and are billed to that Anthropic account. Create a key in the Claude Console (console.anthropic.com).
          </p>
          <KeyField engine="anthropic_api" status={status} />
          {!basic && (
            <div className="grid gap-4 sm:grid-cols-3">
              {TIERS.map((tier) => (
                <Field key={tier} label={TIER_LABEL[tier]}>
                  <Input value={engines.anthropicModels[tier]} onChange={(e) => setEngines({ anthropicModels: { ...engines.anthropicModels, [tier]: e.target.value } })} />
                </Field>
              ))}
            </div>
          )}
        </div>
      )}

      {choice === 'openai_compatible' && (
        <div className="space-y-4" data-testid="engine-openai-compatible">
          <p className="text-sm text-muted">
            Any service that speaks the OpenAI chat protocol: OpenAI (ChatGPT’s models), Google Gemini, OpenRouter, Groq, or free models running on this computer with Ollama or LM Studio. Pick a
            starting point or type the address yourself.
          </p>
          <div className="flex flex-wrap gap-2">
            {PRESETS.map((p) => (
              <Button key={p.name} size="sm" title={p.note} onClick={() => setEngines({ openaiBaseUrl: p.url })}>
                {p.name}
              </Button>
            ))}
          </div>
          <Field label="Service address" hint="For example https://api.openai.com/v1. Plain http:// works only for a service on this computer.">
            <Input value={engines.openaiBaseUrl ?? ''} spellCheck={false} placeholder="https://…/v1" onChange={(e) => setEngines({ openaiBaseUrl: e.target.value.trim() || null })} />
          </Field>
          <KeyField engine="openai_compatible" status={status} optional address={engines.openaiBaseUrl} />
          <div className={basic ? 'grid gap-4' : 'grid gap-4 sm:grid-cols-3'}>
            {TIERS.map((tier) => (
              <Field key={tier} label={TIER_LABEL[tier]} hint="The model’s name as the service writes it.">
                <Input value={engines.openaiModels[tier]} spellCheck={false} onChange={(e) => setEngines({ openaiModels: { ...engines.openaiModels, [tier]: e.target.value } })} />
              </Field>
            ))}
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={engines.openaiImages} onChange={(e) => setEngines({ openaiImages: e.target.checked })} />
            These models can look at pictures (needed to grade drawn or photographed answers)
          </label>
          <Notice tone="warn" title="Smaller models write weaker lessons">
            PACE asks for long, carefully structured answers. Small or free models often write thinner lessons, grade less reliably, and sometimes break the answer format, which
            PACE then has to ask for again. Use the strongest model you can for course and lesson writing.
          </Notice>
        </div>
      )}
    </>
  );
}
