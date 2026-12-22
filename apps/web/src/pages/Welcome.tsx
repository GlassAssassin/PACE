import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleAlert, Loader2, Lock, Route, Timer } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { EngineStatusDto, ProfileDto, ProfileInput } from '@pace/core';
import { api } from '../api';
import { Logo } from '../App';
import { useIsRemote } from '../remote';
import { Badge, Button, Card, Field, Input, Notice, Select } from '../ui';
import { ENGINE_NAME, EngineSetup, lastRealEngine, rememberEngine } from './EngineChoice';

export const AGE_OPTIONS: Array<[string, string]> = [
  ['under_13', 'Under 13'],
  ['13_17', '13–17'],
  ['18_29', '18–29'],
  ['30_49', '30–49'],
  ['50_plus', '50 or older'],
];
const LANGUAGES = ['English', 'Spanish', 'French', 'German', 'Portuguese', 'Italian', 'Japanese', 'Korean', 'Chinese (Simplified)', 'Hindi', 'Arabic'];

/** `setup`: the engine can be chosen right here (the welcome page), not only in Settings. */
export function EngineCheck({ compact = false, setup = false }: { compact?: boolean; setup?: boolean }) {
  const qc = useQueryClient();
  const [choosing, setChoosing] = useState(false);
  // The engine is chosen at the computer; the server refuses it to a paired device.
  const here = useIsRemote() === false;
  const engine = useQuery({ queryKey: ['engine'], queryFn: () => api.engine() });
  const demo = useMutation({
    mutationFn: (e: EngineStatusDto) => api.saveEngineConfig({ ...e.config, adapter: e.config.adapter === 'mock' ? lastRealEngine() : 'mock' }),
    onSuccess: (data, before) => {
      rememberEngine(before.config.adapter);
      setChoosing(false);
      qc.setQueryData(['engine'], data);
    },
  });
  const recheck = useMutation({ mutationFn: () => api.engine(true), onSuccess: (data) => qc.setQueryData(['engine'], data) });

  if (engine.isLoading || !engine.data) {
    return (
      <p className="flex items-center gap-2 text-muted">
        <Loader2 className="size-4 animate-spin" aria-hidden /> Checking the AI engine…
      </p>
    );
  }
  const e = engine.data;
  const isDemo = e.config.adapter === 'mock';
  const name = ENGINE_NAME[e.config.adapter];
  const claude = e.config.adapter === 'claude_code';
  const none = e.config.adapter === 'none';
  const asking = setup && here && (none || choosing);
  const elsewhere = setup && here ? 'Press “Change engine” to fix it.' : 'Settings → AI engine is where to fix it.';
  return (
    <div className="space-y-3" data-testid="engine-check">
      {asking ? (
        <EngineSetup status={e} onDone={() => setChoosing(false)} />
      ) : isDemo ? (
        <Notice tone="accent" title="Demo mode is on">
          The app uses bundled sample content and makes no AI calls. Turn it off to use your own AI engine.
        </Notice>
      ) : e.status.state === 'ready' ? (
        <Notice tone="ok" title={`${name} is ready`}>
          <span className="inline-flex flex-wrap items-center gap-2">
            <CheckCircle2 className="size-4" aria-hidden /> {claude ? `Version ${e.status.version}` : e.status.detail}
            {claude && e.status.plan && <Badge tone="ok">{e.status.plan} plan</Badge>}
          </span>
        </Notice>
      ) : compact ? (
        // On Today the line at the top of the page says what is wrong and what to do (EngineNotice). Said once.
        <p className="font-semibold text-warn" data-testid="engine-check-pointer">
          {none ? 'No AI engine is chosen yet.' : `${name} isn’t ready.`} What to do is at the top of this page.
        </p>
      ) : none ? (
        <Notice tone="accent" title="No AI engine is chosen yet">
          PACE has no AI of its own. {setup ? 'Choose one at the computer PACE runs on.' : 'Choose one below and save, or use Demo mode to look around.'}
        </Notice>
      ) : claude && e.status.state === 'not_installed' ? (
        <Notice tone="warn" title="Claude Code isn’t installed">
          <span className="inline-flex items-start gap-2">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              Install it from the official page, <strong>claude.com/claude-code</strong>, then press “Check again”. Or choose another engine, or try Demo mode first.
            </span>
          </span>
        </Notice>
      ) : claude ? (
        <Notice tone="warn" title={e.status.state === 'not_signed_in' ? 'Claude Code isn’t signed in' : 'Claude Code didn’t respond'}>
          {e.status.state === 'not_signed_in'
            ? 'Open a terminal, run “claude”, and sign in. Then press “Check again”. This app never asks for or stores your sign-in.'
            : e.status.detail}
        </Notice>
      ) : (
        <Notice tone="warn" title={`${name} isn’t ready`}>
          {e.status.detail} {elsewhere}
        </Notice>
      )}
      <div className="flex flex-wrap gap-2">
        {!asking && !none && (
          <Button size="sm" onClick={() => recheck.mutate()} disabled={recheck.isPending}>
            Check again
          </Button>
        )}
        {setup && here && !none && !isDemo && (
          <Button size="sm" onClick={() => setChoosing(!choosing)}>
            {choosing ? 'Keep this engine' : 'Change engine'}
          </Button>
        )}
        <Button size="sm" onClick={() => demo.mutate(e)} disabled={demo.isPending} data-testid="toggle-demo">
          {isDemo ? 'Turn off Demo mode' : 'Use Demo mode'}
        </Button>
      </div>
      {asking && <p className="text-sm text-muted">Demo mode shows sample content and makes no AI calls.</p>}
      {!compact && !none && !asking && (
        <p className="text-sm text-muted">
          {isDemo
            ? 'With Demo mode off, PACE uses the AI engine you choose: Claude Code on this computer, an Anthropic API key, or an OpenAI-compatible service.'
            : claude
              ? 'Lessons and grading run through the Claude Code already installed on this computer, on your own Claude plan. Calls count against that plan’s usage limits. In Settings → AI engine you can choose an Anthropic API key or an OpenAI-compatible service instead.'
              : e.config.adapter === 'anthropic_api'
                ? 'Lessons and grading run through Anthropic’s API with your own key. Each call is billed to that Anthropic account.'
                : 'Lessons and grading run through the service you set in Settings → AI engine. What it costs depends on that service.'}
        </p>
      )}
    </div>
  );
}

export function ProfileForm({ onCreated, submitLabel = 'Create profile' }: { onCreated: (p: ProfileDto) => void; submitLabel?: string }) {
  const [form, setForm] = useState<ProfileInput>({
    displayName: '',
    ageRange: '18_29',
    instructionLanguage: 'English',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    dailyMinutesDefault: 30,
  });
  const create = useMutation({ mutationFn: () => api.createProfile(form), onSuccess: onCreated });
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (form.displayName.trim()) create.mutate();
  };
  return (
    <form onSubmit={submit} className="space-y-4" data-testid="profile-form">
      <Field label="Your name">
        <Input value={form.displayName} maxLength={40} required autoComplete="off" onChange={(e) => setForm({ ...form, displayName: e.target.value })} placeholder="What should the app call you?" />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Age range" hint="Used for tone and suitable content.">
          <Select value={form.ageRange} onChange={(e) => setForm({ ...form, ageRange: e.target.value })}>
            {AGE_OPTIONS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Teach me in">
          <Select value={form.instructionLanguage} onChange={(e) => setForm({ ...form, instructionLanguage: e.target.value })}>
            {LANGUAGES.map((l) => (
              <option key={l}>{l}</option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Minutes a day" hint="Your usual study time. You can change it any day.">
        <Input
          type="number"
          min={5}
          max={480}
          value={form.dailyMinutesDefault}
          onChange={(e) => setForm({ ...form, dailyMinutesDefault: Math.max(5, Math.min(480, Number(e.target.value) || 30)) })}
        />
      </Field>
      {create.isError && <Notice tone="danger">{(create.error as Error).message}</Notice>}
      <Button type="submit" variant="primary" disabled={create.isPending || !form.displayName.trim()}>
        {submitLabel}
      </Button>
    </form>
  );
}

export function Welcome({ onCreated }: { onCreated: (p: ProfileDto) => void }) {
  return (
    <div className="page-glow min-h-full">
      <main className="mx-auto max-w-5xl px-5 py-12 lg:py-16">
        <div className="grid items-start gap-10 lg:grid-cols-[1fr_26rem]">
          <div className="space-y-8 lg:sticky lg:top-16">
            <header>
              <div className="mb-6 flex items-center gap-3">
                <Logo size={52} />
                <span>
                  <span className="block font-display text-2xl leading-none font-extrabold tracking-wide">PACE</span>
                  <span className="block text-sm font-semibold text-muted">Personalized Adaptive Course Engine</span>
                </span>
              </div>
              <h1 className="text-5xl leading-[1.05] font-bold sm:text-6xl">Welcome to PACE</h1>
              <p className="mt-3 font-display text-2xl font-semibold text-accent" data-testid="slogan">
                Learn at your own PACE.
              </p>
              <p className="mt-4 max-w-xl text-xl text-muted">Tell it what you want to learn. It builds the course, teaches it, and makes sure it sticks.</p>
            </header>
            <ul className="space-y-4">
              {(
                [
                  [Route, 'A course made for your goal', 'Type any subject. The app says honestly what it can teach, then plans the levels for you to approve.'],
                  [Timer, 'A few minutes at the right moment', 'Each idea comes back just before you would forget it, so what you learn stays learned.'],
                  [Lock, 'Your data stays here', 'Everything stays on this computer. What leaves it is what the AI engine you choose sends to its service to write lessons and grade answers, and, only if you pair one, what your own phone opens over Tailscale. Settings → What was sent lists the latest requests, with their full text for 30 days.'],
                ] as const
              ).map(([Icon, title, text]) => (
                <li key={title} className="flex gap-4">
                  <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-accent-soft text-accent" aria-hidden>
                    <Icon className="size-5" />
                  </span>
                  <span>
                    <span className="block font-display text-lg font-semibold">{title}</span>
                    <span className="block text-muted">{text}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <div className="space-y-5">
            <Card title="Choose your AI engine" className="shadow-lift">
              <EngineCheck setup />
            </Card>
            <Card title="Create your profile" className="shadow-lift">
              <ProfileForm onCreated={onCreated} />
            </Card>
          </div>
        </div>
      </main>
    </div>
  );
}
