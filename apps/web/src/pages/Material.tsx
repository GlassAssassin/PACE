// A learner's own material for a course (Phase 6, part 6c): the card on a skill's page that lists what was
// added, what was read from it and how much of it has been used, and the part of the new-skill form that takes
// it. Everything read from a file is shown as plain text: it is the learner's own, but it is never run or drawn as markup.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Trash2 } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import type { ExplanationBasis, MaterialDto, MaterialListDto } from '@pace/core';
import { api, type MaterialResult } from '../api';
import { SafeMarkdown } from '../render/Safe';
import { Badge, Button, Card, Field, Input, Notice, Textarea, formatNumber } from '../ui';

/** Said wherever material can be added, before anything is sent anywhere. */
export function SentNotice() {
  return (
    <p className="text-sm text-muted" data-testid="material-sent-notice">
      What you add is sent to the AI engine, a few pages at a time: when the course is planned, and when a lesson is written and checked. It is kept on this computer with your other data. Every
      time some of it is sent, it shows under Settings, in What was sent. You can remove it whenever you like.
    </p>
  );
}

const PDF_LOSSES = 'Only the text of a PDF is read. Its layout, tables, formulas set as pictures, and pictures are not kept, and scanned pages have no text to read.';
const ACCEPT = '.txt,.text,.md,.markdown,.pdf,text/plain,text/markdown,application/pdf';
const megabytes = (bytes: number) => `${Math.round(bytes / 100_000) / 10} MB`;
/** A file's size in the unit that reads best. */
const sizeOf = (bytes: number) => (bytes < 1000 ? `${bytes} bytes` : bytes < 1_000_000 ? `${Math.round(bytes / 1000)} KB` : megabytes(bytes));
/** A passage's place, without the material's own name at the front when its first heading repeats it. */
const placeIn = (material: string, where: string) => (where.startsWith(`${material} › `) ? where.slice(material.length + 3) : where);
/** True for the name code gives a passage that sits under no heading. */
const unnamed = (label: string) => /^part \d+ of \d+$/.test(label);
const plural = (n: number, word: string) => `${formatNumber(n)} ${word}${n === 1 ? '' : 's'}`;

/** One thing waiting to be added: pasted text, or a file. */
export type PendingMaterial = { id: number; title: string; text: string; file: null } | { id: number; title: string; text: null; file: File };

/** Sends what is waiting, one after another. Returns what could not be added, each in the server's own words. */
export async function sendPending(skillId: string, pending: PendingMaterial[]): Promise<string[]> {
  const problems: string[] = [];
  for (const p of pending) {
    const result: MaterialResult = p.file ? await api.addMaterialFile(skillId, p.file, p.title) : await api.addMaterialText(skillId, { title: p.title, text: p.text ?? '' });
    if (!result.ok) problems.push(`${p.file ? p.file.name : p.title || 'The text you pasted'}: ${result.error}${result.fix ? ` ${result.fix}` : ''}`);
  }
  return problems;
}

/**
 * The boxes for adding one piece: a name, then either text to paste or a file. Used by the form for a new skill
 * (where it only collects) and by the card on a skill's page (where it sends straight away).
 */
function AddBoxes({ onAdd, busy, children }: { onAdd: (p: Omit<PendingMaterial, 'id'>) => void; busy: boolean; children?: ReactNode }) {
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const fileBox = useRef<HTMLInputElement>(null);
  const fileId = useId();
  const add = (file: File | null) => {
    if (file) onAdd({ title: title.trim(), text: null, file });
    else if (text.trim()) onAdd({ title: title.trim(), text, file: null });
    else return;
    setTitle('');
    setText('');
    if (fileBox.current) fileBox.current.value = '';
  };
  return (
    <div className="space-y-3 rounded-2xl bg-sunken/70 p-4" data-testid="material-add">
      <Field label="A name for it" hint="Lessons use this name when they say where a point comes from. Leave it empty to use the file's name.">
        <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="Chapter 3 of my statistics book" data-testid="material-title" />
      </Field>
      <Field label="Paste text">
        <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} placeholder="Your notes, a chapter, a syllabus…" data-testid="material-text" />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={() => add(null)} disabled={busy || !text.trim()} data-testid="material-add-text">
          Add this text
        </Button>
        <span className="text-sm text-muted">or</span>
        <label htmlFor={fileId} className="text-sm font-semibold">
          Choose a file (plain text, Markdown or PDF)
        </label>
        <input
          id={fileId}
          ref={fileBox}
          type="file"
          accept={ACCEPT}
          disabled={busy}
          onChange={(e) => add(e.target.files?.[0] ?? null)}
          className="min-h-11 w-full min-w-0 max-w-full rounded-xl sm:w-auto border border-line bg-panel px-3 py-2 text-sm text-fg focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/15 file:mr-3 file:min-h-8 file:rounded-lg file:border-0 file:bg-accent-soft file:px-3 file:font-semibold file:text-accent"
          data-testid="material-file"
        />
      </div>
      {children}
    </div>
  );
}

/** In the form for a new skill: collects material, which is sent once the skill exists. */
export function MaterialPicker({ pending, onChange, busy }: { pending: PendingMaterial[]; onChange: (next: PendingMaterial[]) => void; busy: boolean }) {
  const next = useRef(1);
  return (
    <fieldset className="min-w-0 space-y-3" data-testid="material-picker">
      <legend className="mb-1.5 block text-sm font-semibold">Your own material (optional)</legend>
      <p className="text-sm text-muted">Add your notes, a chapter or a syllabus, and the course is planned and taught from it. Without any, the course is written from what the AI engine knows.</p>
      <SentNotice />
      {pending.length > 0 && (
        <ul className="space-y-2" data-testid="material-pending">
          {pending.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line px-3 py-2 text-[15px]">
              <span className="min-w-0 break-words">
                <FileText className="mr-1.5 inline size-4 align-text-bottom" aria-hidden />
                {p.file ? `${p.title || p.file.name} (${sizeOf(p.file.size)})` : `${p.title || 'Pasted text'} (${plural((p.text ?? '').length, 'character')})`}
              </span>
              <Button type="button" size="sm" variant="ghost" onClick={() => onChange(pending.filter((x) => x.id !== p.id))} disabled={busy}>
                Take it out
              </Button>
            </li>
          ))}
        </ul>
      )}
      <AddBoxes busy={busy} onAdd={(p) => onChange([...pending, { ...p, id: next.current++ } as PendingMaterial])} />
    </fieldset>
  );
}

function ReadText({ skillId, material }: { skillId: string; material: MaterialDto }) {
  const detail = useQuery({ queryKey: ['material', skillId, material.id], queryFn: () => api.material(skillId, material.id) });
  if (detail.isLoading) return <p className="text-sm text-muted">Loading…</p>;
  if (detail.isError || !detail.data) return <Notice tone="danger">{(detail.error as Error | null)?.message ?? 'That could not be loaded.'}</Notice>;
  return (
    <ol className="max-h-96 space-y-3 overflow-y-auto rounded-xl border border-line p-3" tabIndex={0} aria-label={`What was read from ${material.title}`} data-testid={`material-text-${material.key}`}>
      {detail.data.text.map((p) => (
        <li key={p.key}>
          <p className="text-sm font-semibold">
            {p.label}
            {p.used && <span className="ml-2 font-normal text-muted">used so far</span>}
          </p>
          <p className="whitespace-pre-wrap break-words text-[15px]">{p.text}</p>
        </li>
      ))}
    </ol>
  );
}

function MaterialRow({ skillId, material, onChanged }: { skillId: string; material: MaterialDto; onChanged: (list: MaterialListDto) => void }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const remove = useMutation({ mutationFn: () => api.removeMaterial(skillId, material.id), onSuccess: onChanged });
  const from = material.source === 'paste' ? 'Pasted text' : `${material.fileName ?? 'A file'} (${sizeOf(material.bytes)})`;
  const named = material.sections.filter((label) => !unnamed(label));
  return (
    <li className="space-y-2 rounded-2xl border border-line p-4" data-testid={`material-${material.key}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="min-w-0 break-words font-display text-lg font-semibold">{material.title}</h3>
        <Badge>{material.kind === 'pdf' ? 'PDF' : material.kind === 'markdown' ? 'Markdown' : 'Plain text'}</Badge>
      </div>
      <p className="break-words text-sm text-muted">
        {from} · {plural(material.chars, 'character')} of text read, in {plural(material.passages, 'passage')}
        {material.pages !== null && ` · ${plural(material.pages, 'page')}`}
      </p>
      {material.kind === 'pdf' && (
        <p className="text-sm text-muted" data-testid={`material-lost-${material.key}`}>
          {material.pagesWithoutText ? `${plural(material.pagesWithoutText, 'page')} had no text to read. ` : ''}
          {PDF_LOSSES}
        </p>
      )}
      <p className="text-[15px]" data-testid={`material-used-${material.key}`}>
        {material.passagesUsed === 0
          ? 'None of it has been used yet.'
          : `${formatNumber(material.passagesUsed)} of its ${plural(material.passages, 'passage')} ${material.passagesUsed === 1 ? 'has' : 'have'} been given to the course plan or a lesson so far. Lessons point to ${formatNumber(material.passagesPointedTo)} of them.`}
      </p>
      {named.length > 0 ? (
        <p className="break-words text-sm text-muted">
          {material.kind === 'pdf' ? 'Read from: ' : 'Headings found: '}
          {named
            .slice(0, 8)
            .map((label) => placeIn(material.title, label))
            .join(' · ')}
          {material.sectionsTotal > 8 ? ` · and ${formatNumber(material.sectionsTotal - 8)} more` : ''}
        </p>
      ) : (
        <p className="text-sm text-muted">No headings were found in it, so a lesson points to it by part number.</p>
      )}
      {material.fileHere === false && <p className="text-sm text-muted">The file itself is not on this computer. Its text is, and that is what the course uses.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => setOpen((v) => !v)} aria-expanded={open} data-testid={`material-read-${material.key}`}>
          {open ? 'Hide what was read' : 'Show what was read from it'}
        </Button>
        {confirm ? (
          <>
            <span className="text-[15px]">Remove it? Lessons already written keep what they took from it.</span>
            <Button size="sm" variant="danger" onClick={() => remove.mutate()} disabled={remove.isPending} data-testid={`material-confirm-remove-${material.key}`}>
              Yes, remove it
            </Button>
            <Button size="sm" onClick={() => setConfirm(false)}>
              Keep it
            </Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setConfirm(true)} data-testid={`material-remove-${material.key}`}>
            <Trash2 className="size-4" aria-hidden /> Remove
          </Button>
        )}
      </div>
      {remove.isError && <Notice tone="danger">{(remove.error as Error).message}</Notice>}
      {open && <ReadText skillId={skillId} material={material} />}
    </li>
  );
}

/**
 * The card on a skill's page. `planned` says the course outline has been approved, so new material reaches
 * lessons and levels still to be written and not the outline. `problems` are refusals from the new-skill form.
 */
export function MaterialCard({ skillId, planned, problems = [] }: { skillId: string; planned: boolean; problems?: string[] }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['materials', skillId], queryFn: () => api.materials(skillId) });
  const [refusal, setRefusal] = useState<{ error: string; fix: string | null } | null>(null);
  const store = (next: MaterialListDto) => {
    qc.setQueryData(['materials', skillId], next);
    void qc.invalidateQueries({ queryKey: ['material', skillId] });
  };
  const add = useMutation({
    mutationFn: (p: Omit<PendingMaterial, 'id'>) => (p.file ? api.addMaterialFile(skillId, p.file, p.title) : api.addMaterialText(skillId, { title: p.title, text: p.text ?? '' })),
    onSuccess: (result) => {
      if (result.ok) {
        setRefusal(null);
        store(result.list);
      } else setRefusal({ error: result.error, fix: result.fix });
    },
  });
  const data = list.data;
  const full = !!data && data.materials.length >= data.limits.perSkill;
  return (
    <Card title="Your own material">
      <div className="space-y-4" data-testid="material-card">
        <p className="text-[15px]">
          {data && data.materials.length > 0
            ? 'This course is taught from what you added here, where it covers the subject. A lesson says which part of it each explanation comes from.'
            : 'Add your notes, a chapter or a syllabus, and the course is planned and taught from it. Without any, the course is written from what the AI engine knows.'}
        </p>
        <SentNotice />
        {planned && (
          <p className="text-sm text-muted" data-testid="material-planned-note">
            This course is already planned. What you add now is used by lessons written from now on and by levels not yet planned in detail. Lessons already written and the outline you approved stay as they are.
          </p>
        )}
        {list.isError && <Notice tone="danger">{(list.error as Error).message}</Notice>}
        {problems.length > 0 && (
          <Notice tone="warn" title="Some of what you added could not be taken">
            <ul className="list-disc space-y-1 pl-5" data-testid="material-problems">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </Notice>
        )}
        {data && data.materials.length > 0 && (
          <>
            <ul className="space-y-3" data-testid="material-list">
              {data.materials.map((m) => (
                <MaterialRow key={m.id} skillId={skillId} material={m} onChanged={store} />
              ))}
            </ul>
            <p className="text-sm text-muted" data-testid="material-totals">
              {plural(data.materials.length, 'piece')} of {data.limits.perSkill}, {formatNumber(data.chars)} of {formatNumber(data.limits.charsPerSkill)} characters. One call carries at most{' '}
              {formatNumber(data.perCall.outline)} characters of it for a course plan and {formatNumber(data.perCall.lesson)} for a lesson, chosen by matching words with what is being written.
            </p>
          </>
        )}
        {refusal && (
          <Notice tone="danger" title={refusal.error}>
            <span data-testid="material-refusal">{refusal.fix}</span>
          </Notice>
        )}
        {add.isError && <Notice tone="danger">{(add.error as Error).message}</Notice>}
        {full ? (
          <p className="text-sm text-muted">A course can have {data.limits.perSkill} pieces of material. Remove one to add another.</p>
        ) : (
          <AddBoxes busy={add.isPending} onAdd={(p) => add.mutate(p)}>
            {data && (
              <p className="text-sm text-muted">
                A text or Markdown file up to {megabytes(data.limits.textFileBytes)}; a PDF up to {megabytes(data.limits.pdfBytes)} and {data.limits.pdfPages} pages. One piece can hold up to{' '}
                {formatNumber(data.limits.charsEach)} characters of text. {PDF_LOSSES}
              </p>
            )}
            {add.isPending && <p className="text-sm text-muted">Reading it…</p>}
          </AddBoxes>
        )}
      </div>
    </Card>
  );
}

/** Under an explanation in a lesson written from the learner's material: where it comes from, and a note where the two disagree. */
export function ExplanationSource({ basis }: { basis: ExplanationBasis }) {
  return (
    <div className="space-y-2" data-testid="explain-source">
      {basis.from.length > 0 && (
        <p className="break-words text-sm text-muted">
          <FileText className="mr-1.5 inline size-4 align-text-bottom" aria-hidden />
          From your material: {basis.from.map((f) => `${f.material}, ${placeIn(f.material, f.where)}`).join('; ')}.{basis.general ? ' Part of this is from general knowledge, not from your material.' : ''}
        </p>
      )}
      {basis.from.length === 0 && <p className="text-sm text-muted">Not from your material: no part of it was matched to this, so this explanation is from general knowledge.</p>}
      {basis.note_md && (
        <Notice tone="warn" title="Your material and the AI engine disagree here">
          <div data-testid="source-note">
            <SafeMarkdown source={basis.note_md} />
          </div>
        </Notice>
      )}
    </div>
  );
}
