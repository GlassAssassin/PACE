import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useNavigate } from 'react-router';
import type { CallDto, EngineConfigDto, EngineStatusDto, JobDto, ProfileDto, PromptDetailDto } from '@pace/core';
import { api, watchJobs } from '../api';
import { StoredPicture } from '../canvas/MediaExercise';
import { REPORT_REASON_LABEL } from '../lesson/Report';
import { Badge, Button, Card, Field, formatNumber, formatTime, Input, Meter, Notice, Textarea } from '../ui';
import { BackupsCard } from './Backups';
import { DownloadsTab } from './Downloads';
import { OtherDevicesTab } from './OtherDevices';

import { RemindersTab } from './Reminders';
import { SoundTab } from './Sound';
import { ENGINE_NAME, EngineChoice, rememberEngine } from './EngineChoice';
import { EngineCheck } from './Welcome';

const TABS: Array<[string, string]> = [
  ['engine', 'AI engine'],
  ['usage', 'Usage'],
  ['sent', 'What was sent'],
  ['jobs', 'Background work'],
  ['prompts', 'Prompts'],
  ['reports', 'Reports'],
  ['sound', 'Sound and speech'],
  ['downloads', 'Downloads'],
  ['devices', 'Other devices'],

  ['reminders', 'Reminders'],
  ['data', 'Data and privacy'],
];

function PlanLimits({ engine }: { engine: EngineStatusDto }) {
  const rl = engine.rateLimit;
  if (!rl) return <p className="text-sm text-muted">Your plan’s limits appear here after the first AI call in this session.</p>;
  const windows = Object.entries(rl.windows ?? {});
  const label: Record<string, string> = { five_hour: 'This 5-hour window', seven_day: 'This week' };
  return (
    <div className="space-y-3" data-testid="plan-limits">
      {windows.map(([name, w]) => (
        <div key={name}>
          <Meter value={w.utilization} label={label[name] ?? name} tone={w.utilization >= 0.9 ? 'danger' : w.utilization >= 0.75 ? 'warn' : 'accent'} />
          <p className="mt-1 text-sm text-muted">Resets {formatTime(w.resetsAt * 1000)}</p>
        </div>
      ))}
      {windows.some(([, w]) => w.utilization >= 0.9) && (
        <Notice tone="warn">You’re close to your Claude plan’s limit. Background lesson writing will pause when it’s reached and resume after the reset.</Notice>
      )}
    </div>
  );
}

function EngineTab() {
  const qc = useQueryClient();
  const engine = useQuery({ queryKey: ['engine'], queryFn: () => api.engine() });
  const [draft, setDraft] = useState<EngineConfigDto | null>(null);
  useEffect(() => {
    if (engine.data && !draft) setDraft(engine.data.config);
  }, [engine.data, draft]);
  const save = useMutation({
    mutationFn: (c: EngineConfigDto) => api.saveEngineConfig(c),
    onSuccess: (data) => {
      rememberEngine(data.config.adapter);
      qc.setQueryData(['engine'], data);
      setDraft(data.config);
    },
  });
  if (!engine.data || !draft) return <p className="text-muted">Loading…</p>;
  const num = (v: string, min: number, max: number, fallback: number) => Math.max(min, Math.min(max, Math.round(Number(v)) || fallback));
  return (
    <div className="space-y-5">
      <Card title="Status">
        <EngineCheck />
      </Card>
      {engine.data.config.adapter === 'claude_code' && (
        <Card title="Your Claude plan’s limits">
          <PlanLimits engine={engine.data} />
        </Card>
      )}
      <Card title="Engine and limits">
        <div className="space-y-4">
          <EngineChoice draft={draft} setDraft={setDraft} status={engine.data} />
          <hr className="border-line" />
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Calls at once" hint="1–4">
              <Input type="number" min={1} max={4} value={draft.concurrency} onChange={(e) => setDraft({ ...draft, concurrency: num(e.target.value, 1, 4, 2) })} />
            </Field>
            <Field label="AI calls per day" hint="A cap on background work.">
              <Input type="number" min={1} max={5000} value={draft.dailyCallCap} onChange={(e) => setDraft({ ...draft, dailyCallCap: num(e.target.value, 1, 5000, 150) })} />
            </Field>
            <Field label="Output tokens per day">
              <Input
                type="number"
                min={1000}
                step={10000}
                value={draft.dailyOutputTokenCap}
                onChange={(e) => setDraft({ ...draft, dailyOutputTokenCap: num(e.target.value, 1000, 100_000_000, 1_500_000) })}
              />
            </Field>
          </div>
          {save.isError && <Notice tone="danger">{(save.error as Error).message}</Notice>}
          <div className="flex items-center gap-3">
            <Button variant="primary" onClick={() => save.mutate(draft)} disabled={save.isPending}>
              Save
            </Button>
            {save.isSuccess && <span className="text-sm text-ok">Saved.</span>}
          </div>
        </div>
      </Card>
    </div>
  );
}

function UsageTab() {
  // Usage figures change with every call, so this tab always reads fresh numbers.
  const usage = useQuery({ queryKey: ['usage'], queryFn: api.usage, staleTime: 0, refetchOnMount: 'always' });
  const engine = useQuery({ queryKey: ['engine'], queryFn: () => api.engine(), staleTime: 0, refetchOnMount: 'always' });
  return (
    <div className="space-y-5">
      <Card title="Today">
        {engine.data && (
          <div className="space-y-3">
            <Meter value={engine.data.usageToday.calls / engine.data.config.dailyCallCap} label={`${engine.data.usageToday.calls} of ${engine.data.config.dailyCallCap} AI calls`} />
            <Meter
              value={engine.data.usageToday.outputTokens / engine.data.config.dailyOutputTokenCap}
              label={`${formatNumber(engine.data.usageToday.outputTokens)} of ${formatNumber(engine.data.config.dailyOutputTokenCap)} output tokens`}
            />
            <p className="text-sm text-muted">These are the app’s own daily caps. With Claude Code, calls also count against your Claude plan’s limits, shown under AI engine. With an API key, the service bills its own account for each call.</p>
          </div>
        )}
      </Card>
      <Card title="Last 14 days">
        {usage.data?.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-muted">
                <tr>
                  <th className="py-1.5 pr-4 font-medium">Day</th>
                  <th className="py-1.5 pr-4 font-medium">Calls</th>
                  <th className="py-1.5 pr-4 font-medium">Input tokens</th>
                  <th className="py-1.5 pr-4 font-medium">Output tokens</th>
                  <th className="py-1.5 font-medium">AI time</th>
                </tr>
              </thead>
              <tbody>
                {usage.data.map((d) => (
                  <tr key={d.day} className="border-t border-line">
                    <td className="py-1.5 pr-4">{d.day}</td>
                    <td className="py-1.5 pr-4 tabular-nums">{d.calls}</td>
                    <td className="py-1.5 pr-4 tabular-nums">{formatNumber(d.inputTokens)}</td>
                    <td className="py-1.5 pr-4 tabular-nums">{formatNumber(d.outputTokens)}</td>
                    <td className="py-1.5 tabular-nums">{Math.round(d.durationMs / 1000)} s</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-muted">No AI calls yet.</p>
        )}
      </Card>
    </div>
  );
}

const callTone = (c: CallDto) => {
  if (c.status === 'ok') return 'ok';
  if (c.status === 'sending') return 'accent';
  if (c.status === 'rate_limited' || c.status === 'invalid_output' || c.status === 'not_started') return 'warn';
  return c.status === 'cancelled' ? 'neutral' : 'danger';
};

function SentTab() {
  const calls = useQuery({ queryKey: ['calls'], queryFn: api.calls });
  const [openId, setOpenId] = useState<string | null>(null);
  const detail = useQuery({ queryKey: ['call', openId], queryFn: () => api.call(openId!), enabled: !!openId });
  return (
    <div className="space-y-5">
      <Card title="Every AI request">
        <p className="mb-3 text-sm text-muted">The full text of each request and reply is kept for 30 days, then removed. The summary line stays.</p>
        {calls.data?.length ? (
          <ul className="divide-y divide-line" data-testid="calls-list">
            {calls.data.map((c) => (
              <li key={c.id}>
                <button className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-left hover:bg-sunken" onClick={() => setOpenId(openId === c.id ? null : c.id)} aria-expanded={openId === c.id}>
                  <Badge tone={callTone(c)}>{c.status.replace('_', ' ')}</Badge>
                  <span className="font-medium">{c.taskId}</span>
                  <span className="text-sm text-muted">
                    {c.adapter === 'mock' ? 'Demo mode' : (c.model ?? ENGINE_NAME[c.adapter as keyof typeof ENGINE_NAME] ?? c.adapter)} · {formatTime(c.createdAt)}
                    {c.usage ? ` · ${formatNumber(c.usage.outputTokens)} tokens out` : ''}
                  </span>
                </button>
                {openId === c.id && (
                  <div className="space-y-3 pb-4" data-testid="call-detail">
                    {detail.isLoading && <p className="text-sm text-muted">Loading…</p>}
                    {detail.data &&
                      (detail.data.request ? (
                        <>
                          <Body title="Instructions sent" text={String((detail.data.request as { system?: string }).system ?? '')} />
                          <Body title="Data sent" text={JSON.stringify((detail.data.request as { input?: unknown }).input, null, 2)} />
                          {(detail.data.images ?? []).length > 0 && (
                            // A picture that was sent is shown here like the text that went with it, for as long as the text is kept.
                            <details className="overflow-hidden rounded-2xl border border-line" open data-testid="call-images">
                              <summary className="cursor-pointer px-3 py-2 text-sm font-medium">{detail.data.images!.length === 1 ? 'Picture sent' : 'Pictures sent'}</summary>
                              <div className="space-y-3 border-t border-line bg-sunken px-3 py-3">
                                {detail.data.images!.map((image) => (
                                  <div key={image.id} className="space-y-1.5">
                                    {image.available ? <StoredPicture id={image.id} alt="A picture that was sent to the AI engine" /> : <p className="text-sm text-muted">[picture deleted]</p>}
                                    <p className="text-sm text-muted">
                                      {image.mime.replace('image/', '').toUpperCase()}
                                      {image.width && image.height ? `, ${image.width} by ${image.height} pixels` : ''}, {formatNumber(Math.max(1, Math.round(image.bytes / 1024)))} KB. This is the copy the app made from its pixels; nothing else of the file was sent.
                                    </p>
                                  </div>
                                ))}
                              </div>
                            </details>
                          )}
                          <Body title="Reply" text={detail.data.response ? JSON.stringify(detail.data.response, null, 2) : (detail.data.error ?? 'No reply was received.')} />
                        </>
                      ) : (
                        <p className="text-sm text-muted">The full text of this call has been removed under the 30-day retention rule.</p>
                      ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">Nothing has been sent yet.</p>
        )}
      </Card>
    </div>
  );
}

function Body({ title, text }: { title: string; text: string }) {
  return (
    <details className="overflow-hidden rounded-2xl border border-line" open={title !== 'Instructions sent'}>
      <summary className="cursor-pointer px-3 py-2 text-sm font-medium">{title}</summary>
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap border-t border-line bg-sunken px-3 py-2 font-mono text-[13px]">{text}</pre>
    </details>
  );
}

function JobsTab() {
  const qc = useQueryClient();
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: api.jobs });
  useEffect(
    () =>
      watchJobs((job) => {
        qc.setQueryData<JobDto[]>(['jobs'], (old) => {
          const rest = (old ?? []).filter((j) => j.id !== job.id);
          return [job, ...rest].sort((a, b) => b.createdAt - a.createdAt);
        });
        if (job.status !== 'running' && job.status !== 'queued') {
          for (const key of ['calls', 'usage', 'engine']) void qc.invalidateQueries({ queryKey: [key] });
        }
      }),
    [qc],
  );
  const start = useMutation({ mutationFn: () => api.startEngineCheck(3), onSuccess: () => qc.invalidateQueries({ queryKey: ['jobs'] }) });
  const cancel = useMutation({ mutationFn: (id: string) => api.cancelJob(id) });
  const tone = (j: JobDto) => (j.status === 'succeeded' ? 'ok' : j.status === 'failed' ? 'danger' : j.status === 'paused' ? 'warn' : j.status === 'cancelled' ? 'neutral' : 'accent');
  return (
    <div className="space-y-5">
      <Card
        title="Background work"
        action={
          <Button size="sm" onClick={() => start.mutate()} disabled={start.isPending} data-testid="start-engine-check">
            Run a 3-step engine check
          </Button>
        }
      >
        <p className="mb-3 text-sm text-muted">Course maps and lessons are written here in the background. For now, the engine check shows the queue working: stages, progress and cancel.</p>
        {jobs.data?.length ? (
          <ul className="space-y-3" data-testid="jobs-list">
            {jobs.data.map((j) => (
              <li key={j.id} className="rounded-2xl border border-line p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={tone(j)}>{j.status}</Badge>
                  <span className="font-medium">{j.stage}</span>
                  <span className="text-sm text-muted">{formatTime(j.createdAt)}</span>
                  {(j.status === 'running' || j.status === 'queued' || j.status === 'paused') && (
                    <Button size="sm" variant="ghost" className="ml-auto" onClick={() => cancel.mutate(j.id)}>
                      Cancel
                    </Button>
                  )}
                </div>
                <div className="mt-2">
                  <Meter value={j.progress / 100} label={`${j.usedCalls} of ${j.reservedCalls} AI calls`} />
                </div>
                {j.error && <p className="mt-1.5 text-sm text-danger">{j.error}</p>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">No background work yet.</p>
        )}
      </Card>
    </div>
  );
}

function DataTab({ profile, onDeleted }: { profile: ProfileDto; onDeleted: () => void }) {
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const exportData = useMutation({
    mutationFn: () => api.exportProfile(profile.id),
    onSuccess: (data) => {
      const download = (text: string, filename: string, type: string) => {
        const url = URL.createObjectURL(new Blob([text], { type }));
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      };
      download(JSON.stringify(data.json, null, 2), data.filename + '.json', 'application/json');
      download(data.passportMd, data.filename + '-passport.md', 'text/markdown;charset=utf-8');
    },
  });
  const importData = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('Choose a PACE JSON export file first.');
      if (file.size > 50 * 1024 * 1024) throw new Error('The import file is too large. The limit is 50 MiB.');
      let document: unknown;
      try { document = JSON.parse(await file.text()); }
      catch { throw new Error('This file could not be read as JSON. Choose a PACE JSON export file.'); }
      return api.importProfile(document);
    },
    onSuccess: async () => { await qc.invalidateQueries(); },
  });
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({ mutationFn: () => api.deleteProfile(profile.id), onSuccess: onDeleted });
  return (
    <div className="space-y-5">
      <Card title="Where your data lives">
        <p>
          Everything is stored on this computer, in the <code className="font-mono text-sm">.pace</code> folder inside your user folder. The app only listens on this computer (127.0.0.1).
          Other devices can reach it only if you turn on “Other devices” in these settings, and then only the devices you have paired.
        </p>
        <p className="mt-2 text-muted">
          Requests the AI engine sends go to Anthropic under your Claude plan’s terms. The app can delete its own copies, but not copies Anthropic keeps.
        </p>
      </Card>
      <Card title="Take your data with you">
        <div className="min-w-0 space-y-4 break-words">
          <p>Save this profile as a JSON file you can restore, and a Learner Passport you can read. AI call body files and installation settings are not included.</p>
          <Button onClick={() => exportData.mutate()} disabled={exportData.isPending} data-testid="export-profile">
            {exportData.isPending ? 'Preparing your files...' : 'Export this profile'}
          </Button>
          {exportData.isSuccess && <Notice tone="ok">Your JSON export and Learner Passport downloads are ready.</Notice>}
          {exportData.isError && <Notice tone="danger">{exportData.error.message}</Notice>}
          <Field label="Import a profile from a file" hint="Choose a PACE JSON export, up to 50 MiB. The file and this app must use the same schema version.">
            <Input type="file" accept=".json,application/json" disabled={importData.isPending} className="min-w-0 max-w-full py-2 text-sm" onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              importData.reset();
            }} data-testid="import-profile-file" />
          </Field>
          <p className="text-sm text-muted">If the profile is already here, delete it first to restore it from a file.</p>
          <Button onClick={() => importData.mutate()} disabled={!file || importData.isPending} data-testid="import-profile">
            {importData.isPending ? 'Importing...' : 'Import selected profile'}
          </Button>
          {importData.isSuccess && <Notice tone="ok">Imported {importData.data.displayName}. Use Switch profile to open it.</Notice>}
          {importData.isError && <Notice tone="danger">{importData.error.message}</Notice>}
        </div>
      </Card>
      <BackupsCard />
      <Card title="Profiles">
        <p className="text-muted">Profiles keep learning separate; they aren’t private from other people using this computer.</p>
      </Card>
      <Card title={`Delete “${profile.displayName}”`}>
        <p className="mb-3">This removes the profile and everything stored for it: AI call logs, background work and, later, all learning history. It can’t be undone.</p>
        {confirming ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="danger" onClick={() => remove.mutate()} disabled={remove.isPending} data-testid="confirm-delete-profile">
              Yes, delete everything for this profile
            </Button>
            <Button onClick={() => setConfirming(false)}>Keep it</Button>
          </div>
        ) : (
          <Button variant="danger" onClick={() => setConfirming(true)} data-testid="delete-profile">
            Delete this profile…
          </Button>
        )}
        {remove.isError && <Notice tone="danger">{(remove.error as Error).message}</Notice>}
      </Card>
    </div>
  );
}

/** The prompt editor: read what each AI task is told, change it locally, or put the shipped version back. */
function ReportsTab() {
  const qc = useQueryClient();
  // While a rewrite is under way the list keeps itself up to date.
  const list = useQuery({ queryKey: ['reports'], queryFn: api.reports, refetchInterval: (q) => (q.state.data?.some((r) => r.rewrite === 'writing') ? 3000 : false) });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteReport(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['reports'] });
      // A review card set aside by the report is due again.
      void qc.invalidateQueries({ queryKey: ['today'] });
    },
  });
  const rewrite = useMutation({ mutationFn: (id: string) => api.rewriteReport(id), onSuccess: () => qc.invalidateQueries({ queryKey: ['reports'] }) });
  const error = (list.error ?? remove.error ?? rewrite.error) as Error | null;
  return (
    <Card title="Reported problems">
      <p className="mb-4 text-sm text-muted">
        Problems you reported in lessons and reviews. The lesson a report is about is written again with what you said, and checked like any other lesson before it replaces the old one. A reported review card
        is set aside until then, and comes back with the new question; deleting its report brings the card back as it was. Each report is also kept with the question it was about, as a test case for improving
        the prompts that wrote it. What you wrote yourself is part of the test case only where you chose to include it.
      </p>
      {error && <Notice tone="danger">{error.message}</Notice>}
      {list.data?.length === 0 && (
        <p className="text-muted" data-testid="reports-empty">
          Nothing reported yet. Every lesson step and review card has “Report a problem”.
        </p>
      )}
      <ul className="divide-y divide-line" data-testid="report-list">
        {list.data?.map((r) => (
          <li key={r.id} className="flex flex-wrap items-start gap-3 py-3.5" data-testid="report-row">
            <div className="min-w-0 flex-1 space-y-1">
              <p className="flex flex-wrap items-center gap-2 font-semibold">
                {REPORT_REASON_LABEL[r.reason]}
                <Badge>{r.surface === 'review' ? 'Review card' : r.excerpt === null ? 'Whole lesson' : 'Lesson step'}</Badge>
                {r.includeAnswer && <Badge tone="ok">Your answer included</Badge>}
                {r.rewrite === 'done' && <Badge tone="ok">Rewritten</Badge>}
                {r.rewrite === 'writing' && <Badge tone="accent">Being rewritten</Badge>}
                {r.rewrite === 'failed' && <Badge>Rewrite didn’t pass its checks</Badge>}
              </p>
              <p className="text-sm text-muted">{[r.skillTitle, r.lessonTitle, formatTime(r.createdAt)].filter(Boolean).join(' · ')}</p>
              {r.excerpt && <p className="text-sm break-words">“{r.excerpt}”</p>}
              {r.note && <p className="text-sm break-words text-muted">Your note: {r.note}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              {(r.rewrite === 'failed' || r.rewrite === 'waiting') && (
                <Button size="sm" onClick={() => rewrite.mutate(r.id)} disabled={rewrite.isPending} data-testid="report-rewrite">
                  {r.rewrite === 'failed' ? 'Try the rewrite again' : 'Rewrite it now'}
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => remove.mutate(r.id)} disabled={remove.isPending} data-testid="report-delete">
                Delete
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function PromptsTab() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['prompts'], queryFn: api.prompts });
  const [file, setFile] = useState<string | null>(null);
  const selected = file ?? list.data?.[0]?.file ?? null;
  const detail = useQuery({ queryKey: ['prompt', selected], queryFn: () => api.prompt(selected!), enabled: !!selected });
  const [draft, setDraft] = useState<{ file: string; text: string } | null>(null);
  const text = draft && draft.file === selected ? draft.text : (detail.data?.current ?? '');
  const store = (d: PromptDetailDto) => {
    qc.setQueryData(['prompt', d.file], d);
    void qc.invalidateQueries({ queryKey: ['prompts'] });
    setDraft(null);
  };
  const save = useMutation({ mutationFn: () => api.savePrompt(selected!, text), onSuccess: store });
  const reset = useMutation({ mutationFn: () => api.resetPrompt(selected!), onSuccess: store });
  const changed = !!detail.data && text !== detail.data.current;
  const error = (list.error ?? detail.error ?? save.error ?? reset.error) as Error | null;
  return (
    <div className="space-y-5">
      <Card title="Prompts">
        <p className="mb-4 text-sm text-muted">
          These are the instructions each AI task is given. You can change them here; an edit is kept on this computer and used in place of the shipped prompt until you reset it. A mistake can make lessons worse
          or stop them being written, so change one thing at a time. Every AI call records which version of its prompt it used.
        </p>
        <div className="grid gap-5 lg:grid-cols-[17rem_1fr]">
          <ul className="space-y-1" data-testid="prompt-list">
            {list.data?.map((p) => (
              <li key={p.file}>
                <button
                  onClick={() => setFile(p.file)}
                  aria-current={p.file === selected}
                  className={`flex w-full items-center justify-between gap-2 rounded-2xl px-3 py-2 text-left text-sm transition-colors ${p.file === selected ? 'bg-accent-soft font-semibold text-accent' : 'hover:bg-sunken'}`}
                >
                  <span className="min-w-0">
                    <span className="block truncate">{p.title}</span>
                    {p.task && <span className="block truncate font-mono text-xs text-muted">{p.task}</span>}
                  </span>
                  {p.edited && <Badge tone="warn">Edited</Badge>}
                </button>
              </li>
            ))}
          </ul>
          {detail.data && (
            <div className="min-w-0 space-y-3" data-testid="prompt-editor">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm">{detail.data.file}</span>
                <Badge tone={detail.data.edited ? 'warn' : 'neutral'}>{detail.data.edited ? 'Your edit is in use' : 'Shipped version'}</Badge>
                <span className="text-xs text-muted">version {detail.data.version}</span>
              </div>
              <Textarea
                aria-label="Prompt text"
                rows={22}
                spellCheck={false}
                className="font-mono text-[13px] leading-relaxed"
                value={text}
                onChange={(e) => setDraft({ file: detail.data.file, text: e.target.value })}
              />
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="primary" onClick={() => save.mutate()} disabled={!changed || save.isPending} data-testid="save-prompt">
                  {save.isPending ? 'Saving…' : 'Save my edit'}
                </Button>
                <Button onClick={() => reset.mutate()} disabled={(!detail.data.edited && !changed) || reset.isPending} data-testid="reset-prompt">
                  Reset to default
                </Button>
                {changed && <span className="text-sm text-muted">Not saved yet.</span>}
              </div>
            </div>
          )}
        </div>
        {error && (
          <div className="mt-3">
            <Notice tone="danger">{error.message}</Notice>
          </div>
        )}
      </Card>
    </div>
  );
}

export function Settings({ profile, onProfileDeleted }: { profile: ProfileDto; onProfileDeleted: () => void }) {
  const navigate = useNavigate();
  return (
    <div className="space-y-6">
      <h1 className="text-[2rem] leading-tight font-bold sm:text-[2.4rem]">Settings</h1>
      <nav className="flex w-fit max-w-full flex-wrap gap-1 rounded-3xl bg-sunken p-1" aria-label="Settings sections">
        {TABS.map(([to, label]) => (
          <NavLink
            key={to}
            to={`/settings/${to}`}
            className={({ isActive }) => `flex min-h-9 items-center rounded-full px-4 text-sm font-semibold transition-colors ${isActive ? 'bg-panel text-fg shadow-card' : 'text-muted hover:text-fg'}`}
          >
            {label}
          </NavLink>
        ))}
      </nav>
      <Routes>
        <Route index element={<Navigate to="/settings/engine" replace />} />
        <Route path="engine" element={<EngineTab />} />
        <Route path="usage" element={<UsageTab />} />
        <Route path="sent" element={<SentTab />} />
        <Route path="jobs" element={<JobsTab />} />
        <Route path="prompts" element={<PromptsTab />} />
        <Route path="reports" element={<ReportsTab />} />
        <Route path="sound" element={<SoundTab />} />
        <Route path="downloads" element={<DownloadsTab />} />
        <Route path="devices" element={<OtherDevicesTab />} />

        <Route path="reminders" element={<RemindersTab profile={profile} />} />
        <Route
          path="data"
          element={
            <DataTab
              profile={profile}
              onDeleted={() => {
                onProfileDeleted();
                navigate('/');
              }}
            />
          }
        />
      </Routes>
      {/* For the person who runs this copy of PACE, not for a learner: it is about the grader, not about anyone's learning. */}
      <p className="text-sm text-muted" data-testid="grader-check-line">
        If you run this copy of PACE: you can{' '}
        <Link to="/settings/grader-check" className="inline-flex min-h-6 items-center rounded-lg font-semibold text-accent hover:underline" data-testid="open-grader-check">
          check the grader by hand
        </Link>
        . It takes about twenty minutes.
      </p>
    </div>
  );
}
