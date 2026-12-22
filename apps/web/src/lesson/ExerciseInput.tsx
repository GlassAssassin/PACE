import { ArrowDown, ArrowUp } from 'lucide-react';
import type { ExercisePublic, ExerciseResponse } from '@pace/core';
import { Button, Input, Select, Textarea } from '../ui';

/** An empty answer of the right shape for an exercise. */
export function emptyResponse(e: ExercisePublic): ExerciseResponse {
  switch (e.type) {
    case 'mcq':
    case 'multi_select':
      return { type: e.type, option_ids: [] };
    case 'cloze':
      return { type: 'cloze', blanks: (e.blanks ?? []).map((id) => ({ id, text: '' })) };
    case 'ordering':
      return { type: 'ordering', order: (e.items ?? []).map((i) => i.id) };
    case 'matching':
      return { type: 'matching', pairs: [] };
    case 'worked_problem':
      return { type: 'worked_problem', text: '', final: '' };
    case 'erroneous_example':
    case 'code':
    case 'sql':
      // A code exercise has an editor of its own (../code/CodeExercise) and never uses this control; an erroneous example is taken inside its ladder (./Procedures).
      return { type: 'free_response', text: '' };
    case 'sing_pitch':
    case 'rhythm_tap':
    case 'play_along_mic':
    case 'play_along_midi':
    case 'speak_phrase':
    case 'dictation':
      // A sound-input exercise has a form of its own (../audio/AudioAnswer) and never uses this control.
      return { type: 'free_response', text: '' };
    case 'draw_canvas':
    case 'upload_critique':
      // Nor does a drawing or an upload (../canvas/MediaExercise).
      return { type: 'free_response', text: '' };
    case 'handwriting_stroke':
      // Nor does stroke-order practice (../handwriting/StrokeExercise).
      return { type: 'free_response', text: '' };
    default:
      return { type: e.type, text: '' };
  }
}

/** Has the learner entered anything at all? An ordering always counts: its starting order is an answer. */
export function hasAnswer(r: ExerciseResponse): boolean {
  if (r.type === 'worked_problem') return !!r.text.trim() || !!r.final?.trim();
  if ('text' in r) return !!r.text.trim();
  if ('option_ids' in r) return r.option_ids.length > 0;
  if ('pairs' in r) return r.pairs.length > 0;
  if ('blanks' in r) return r.blanks.some((b) => b.text.trim());
  return true;
}

interface Props {
  exercise: ExercisePublic;
  value: ExerciseResponse;
  onChange: (value: ExerciseResponse) => void;
  disabled?: boolean;
}

/** The answer control for each exercise type. Every control works from the keyboard. */
export function ExerciseInput({ exercise: e, value, onChange, disabled }: Props) {
  if (value.type === 'free_recall' || value.type === 'free_response') {
    return <Textarea rows={4} aria-label="Your answer" placeholder="Answer in your own words" value={value.text} disabled={disabled} onChange={(ev) => onChange({ ...value, text: ev.target.value })} />;
  }
  if (value.type === 'worked_problem') {
    return (
      <div className="space-y-3">
        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold">Your working</span>
          <Textarea rows={4} placeholder="Show each step" value={value.text} disabled={disabled} onChange={(ev) => onChange({ ...value, text: ev.target.value })} />
        </label>
        <label className="block max-w-xs">
          <span className="mb-1.5 block text-sm font-semibold">Final answer</span>
          <Input inputMode="decimal" value={value.final ?? ''} disabled={disabled} onChange={(ev) => onChange({ ...value, final: ev.target.value })} />
        </label>
      </div>
    );
  }
  // A music answer has its own form (music/MusicAnswer.tsx); typed plainly here if it ever arrives without one.
  if (value.type === 'short_answer' || value.type === 'music_theory' || value.type === 'notation_read' || value.type === 'ear_training') {
    return <Input aria-label="Your answer" value={value.text} disabled={disabled} onChange={(ev) => onChange({ ...value, text: ev.target.value })} />;
  }
  if (value.type === 'mcq' || value.type === 'multi_select') {
    const multi = value.type === 'multi_select';
    const toggle = (id: string) =>
      onChange({ ...value, option_ids: multi ? (value.option_ids.includes(id) ? value.option_ids.filter((x) => x !== id) : [...value.option_ids, id]) : [id] });
    return (
      <fieldset className="space-y-2" disabled={disabled}>
        <legend className="mb-1 text-sm text-muted">{multi ? 'Choose every one that applies.' : 'Choose one.'}</legend>
        {(e.options ?? []).map((o) => (
          <label
            key={o.id}
            className="flex min-h-13 cursor-pointer items-center gap-3 rounded-2xl border border-line bg-panel px-4 py-2.5 transition-colors hover:border-fg/25 has-[:checked]:border-accent has-[:checked]:bg-accent-soft has-[:checked]:font-semibold has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-accent/20"
          >
            <input type={multi ? 'checkbox' : 'radio'} name={`ex-${e.id}`} className="size-6 shrink-0 accent-(--accent)" checked={value.option_ids.includes(o.id)} onChange={() => toggle(o.id)} />
            <span>{o.text_md}</span>
          </label>
        ))}
      </fieldset>
    );
  }
  if (value.type === 'cloze') {
    return (
      <div className="grid gap-3 sm:grid-cols-2">
        {value.blanks.map((b, i) => (
          <label key={b.id} className="block">
            <span className="mb-1.5 block text-sm font-semibold">Blank {i + 1}</span>
            <Input value={b.text} disabled={disabled} onChange={(ev) => onChange({ ...value, blanks: value.blanks.map((x) => (x.id === b.id ? { ...x, text: ev.target.value } : x)) })} />
          </label>
        ))}
      </div>
    );
  }
  if (value.type === 'ordering') {
    const text = new Map((e.items ?? []).map((i) => [i.id, i.text_md]));
    const move = (index: number, by: number) => {
      const order = [...value.order];
      const [item] = order.splice(index, 1);
      order.splice(index + by, 0, item!);
      onChange({ ...value, order });
    };
    return (
      <ol className="space-y-2">
        {value.order.map((id, i) => (
          <li key={id} className="flex items-center gap-2 rounded-2xl border border-line bg-panel px-4 py-2">
            <span className="w-6 text-sm tabular-nums text-muted">{i + 1}.</span>
            <span className="min-w-0 flex-1">{text.get(id) ?? id}</span>
            <Button size="sm" variant="ghost" aria-label={`Move "${text.get(id) ?? id}" up`} disabled={disabled || i === 0} onClick={() => move(i, -1)}>
              <ArrowUp className="size-4" aria-hidden />
            </Button>
            <Button size="sm" variant="ghost" aria-label={`Move "${text.get(id) ?? id}" down`} disabled={disabled || i === value.order.length - 1} onClick={() => move(i, 1)}>
              <ArrowDown className="size-4" aria-hidden />
            </Button>
          </li>
        ))}
      </ol>
    );
  }
  // matching
  const chosen = new Map(value.pairs.map((p) => [p.left, p.right]));
  return (
    <ul className="space-y-2">
      {(e.left ?? []).map((l) => (
        <li key={l.id} className="grid items-center gap-2 sm:grid-cols-2">
          <span id={`m-${e.id}-${l.id}`}>{l.text_md}</span>
          <Select
            aria-labelledby={`m-${e.id}-${l.id}`}
            value={chosen.get(l.id) ?? ''}
            disabled={disabled}
            onChange={(ev) => {
              const rest = value.pairs.filter((p) => p.left !== l.id);
              onChange({ ...value, pairs: ev.target.value ? [...rest, { left: l.id, right: ev.target.value }] : rest });
            }}
          >
            <option value="">Choose…</option>
            {(e.right ?? []).map((r) => (
              <option key={r.id} value={r.id}>
                {r.text_md}
              </option>
            ))}
          </Select>
        </li>
      ))}
    </ul>
  );
}
