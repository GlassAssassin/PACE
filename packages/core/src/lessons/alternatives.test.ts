import { describe, expect, it } from 'vitest';
import { demoLesson } from '../../../ai/src/demoContent';
import { currentCapabilities, WIDGETS } from '../catalog';
import { applyLessonPatches, lessonSolveItems } from '../content/verify';
import { buildEvalCase, reportExcerpt } from '../reports';
import { tutorContext } from '../tutor/context';
import { checkLesson, type LessonCheckContext } from './checks';
import { alternativeExplanationSchema, lessonOutput, type LessonOutput, type SegmentOfKind } from './schema';
import { act, buildSteps, initialProgress, viewLesson, type LessonAction, type ProgressState, type SessionContext } from './session';
import { WIDGET_FIXTURES, MINIMAP_FIXTURE_MAP } from '../widgets/fixtures';
import { alternativeWidgetSchema, type WidgetName } from '../widgets/schema';

const PLAN = [{ node_id: 'n1', sequencing: 'example_first', primary_format: 'text', ladder_start: null, feedback_condition: 'hint_ladder' }] as const;
const original = () => lessonOutput.parse(demoLesson({
  skill: { title: 'Percentages' }, lesson: { id: 'les1' },
  nodes: [{ id: 'n1', title: 'A percentage', kind: 'concept' }], teaching_plan: PLAN,
}));
const resolve = (lesson: LessonOutput) => lesson.segments.find((s): s is SegmentOfKind<'resolve'> => s.kind === 'resolve')!;
const alternative = (name: WidgetName = 'worked_example_stepper') => {
  const { prediction_gate: _gate, explain_prompt: _explain, retrieval_prompts: _recall, ...widget } = structuredClone(WIDGET_FIXTURES[name]);
  return alternativeExplanationSchema.parse({ format: 'interactive', content_md: 'Try the idea a different way.', widget });
};
const lesson = () => {
  const l = original();
  resolve(l).alt_explanations = [alternative()];
  return l;
};
const context: LessonCheckContext = { lessonKey: 'les1', nodes: [{ key: 'n1', kind: 'concept', hasTemplate: false }], plan: [...PLAN], capabilities: currentCapabilities() };
const problems = (change: (l: LessonOutput) => void, c = context) => {
  const l = lesson();
  change(l);
  return checkLesson(l, c).join('\n');
};

describe('alternative widget shape and checks', () => {
  it('accepts every catalog widget without unused teaching fields and requires a text alternative', () => {
    for (const name of WIDGETS) {
      const alt = alternative(name);
      expect(alternativeWidgetSchema.parse(alt.widget)).toEqual(alt.widget);
      expect(checkLesson({ ...original(), segments: original().segments.map((s) => s.kind === 'resolve' ? { ...s, alt_explanations: [alt] } : s) }, context), name).toEqual([]);
      expect(alternativeWidgetSchema.safeParse({ ...alt.widget, text_alternative: undefined }).success).toBe(false);
    }
    expect(alternativeWidgetSchema.safeParse({ ...alternative().widget, prediction_gate: null, explain_prompt: null, retrieval_prompts: [] }).success).toBe(true);
    expect(alternativeWidgetSchema.safeParse({ ...alternative().widget, retrieval_prompts: null }).success).toBe(true);
  });

  it('requires format and widget together and refuses gates, explanation tasks and recall ids', () => {
    const alt = alternative();
    for (const bad of [
      { ...alt, widget: undefined }, { ...alt, widget: null }, { ...alt, format: 'text' }, { ...alt, format: 'visual' },
      { ...alt, widget: { ...alt.widget, prediction_gate: 'Guess first' } },
      { ...alt, widget: { ...alt.widget, explain_prompt: 'Explain it' } },
      { ...alt, widget: { ...alt.widget, retrieval_prompts: ['e1'] } },
      { ...alt, widget: { ...alt.widget, widget: 'iframe' } },
      { ...alt, widget: { ...alt.widget, params: { html: '<b>hello</b>' } } },
    ]) expect(alternativeExplanationSchema.safeParse(bad).success).toBe(false);
    expect(problems((l) => { resolve(l).alt_explanations[0]!.widget = null; })).toMatch(/interactive format needs a widget/);
    expect(problems((l) => { resolve(l).alt_explanations[0]!.format = 'text'; })).toMatch(/must be interactive/);
    expect(problems((l) => { Object.assign(resolve(l).alt_explanations[0]!.widget!, { retrieval_prompts: ['e1'] }); })).toMatch(/must not name graded recall questions/);
    expect(problems((l) => { Object.assign(resolve(l).alt_explanations[0]!.widget!, { prediction_gate: 'Guess' }); })).toMatch(/has no prediction gate/);
    expect(problems((l) => { Object.assign(resolve(l).alt_explanations[0]!.widget!, { explain_prompt: 'Explain' }); })).toMatch(/has no explanation task/);
  });

  it('applies catalog, settings, parameter, minimap and leak checks to optional help', () => {
    expect(problems((l) => {
      const alt = alternative('parameter_slider');
      if (alt.widget?.widget !== 'parameter_slider') throw new Error('slider');
      alt.widget.params.sliders = alt.widget.params.sliders.map((s) => ({ ...s, min: 0, max: 100, step: 1, initial: 0 }));
      resolve(l).alt_explanations = [alt];
    })).toMatch(/10,201 settings in all/);
    expect(problems(() => {}, { ...context, capabilities: { ...currentCapabilities(), widgets: ['contrast_toggle'] } })).toMatch(/not in the widget catalog/);
    expect(problems((l) => {
      const alt = alternative('parameter_slider');
      if (alt.widget?.widget !== 'parameter_slider') throw new Error('slider');
      alt.widget.params.sliders[0]!.max = 1000000;
      resolve(l).alt_explanations = [alt];
    })).toMatch(/too fine|settings in all/);
    expect(problems((l) => {
      const alt = alternative('parameter_slider');
      if (alt.widget?.widget !== 'parameter_slider') throw new Error('slider');
      alt.widget.params.curves[0]!.expr = '1 / (x - 10)';
      resolve(l).alt_explanations = [alt];
    })).toMatch(/has no value at x=10/);
    expect(problems((l) => {
      const alt = alternative('concept_minimap');
      if (alt.widget?.widget !== 'concept_minimap') throw new Error('minimap');
      alt.widget.params.focus = 'n2';
      resolve(l).alt_explanations = [alt];
    })).toMatch(/params.focus: must be "n1"/);
    expect(problems((l) => { resolve(l).alt_explanations[0]!.widget!.text_alternative = 'The result is: so 15% of 80 is 12.'; })).toMatch(/text_alternative: gives away the result/);
    expect(problems((l) => {
      const alt = alternative();
      if (alt.widget?.widget !== 'worked_example_stepper') throw new Error('stepper');
      alt.widget.params.steps[0]!.ask = alt.widget.params.steps[0]!.step_md;
      resolve(l).alt_explanations = [alt];
    })).toMatch(/question contains the step/);
    expect(problems((l) => { resolve(l).alt_explanations[0]!.widget!.text_alternative = '  '; })).toMatch(/must not be blank/);
  });

  it('counts interactive as a different format while retaining the planned first explanation', () => {
    expect(checkLesson(lesson(), context)).toEqual([]);
    expect(problems((l) => { resolve(l).format = 'visual'; })).toMatch(/teaching plan says "text"/);
  });

  it('preserves old lesson parsing, views, steps and stored explanation progress', () => {
    const old = original();
    expect(lessonOutput.parse(JSON.parse(JSON.stringify(old)))).toEqual(old);
    expect(buildSteps(lesson())).toEqual(buildSteps(old));
    const ctx = session(old);
    const p = { ...initialProgress(), stepIndex: buildSteps(old).findIndex((s) => s.type === 'explain'), steps: { [resolve(old).id]: { showing: 1, switches: 1 } } };
    const shown = viewLesson(ctx, p).steps.at(-1)!;
    expect(shown).toMatchObject({ type: 'explain', content_md: resolve(old).alt_explanations[0]!.content_md, showing: 1 });
    expect(shown).not.toHaveProperty('widget');
    expect(act(ctx, p, { type: 'continue' }, () => 'unused').ok).toBe(true);
  });
});

function session(l = lesson()): SessionContext {
  return { lesson: l, nodes: [{ key: 'n1', title: 'A percentage', kind: 'concept', template: null }], plan: [...PLAN], seed: 'alt-seed', map: MINIMAP_FIXTURE_MAP };
}
function player(ctx = session()) {
  let progress: ProgressState = { ...initialProgress(), stepIndex: buildSteps(ctx.lesson).findIndex((s) => s.type === 'explain') };
  return {
    now: () => viewLesson(ctx, progress).steps.at(-1)!,
    send: (a: LessonAction) => {
      const result = act(ctx, progress, a, () => 'unused');
      if (result.ok) progress = JSON.parse(JSON.stringify(result.progress)) as ProgressState;
      return result;
    },
  };
}

describe('alternative widget session', () => {

  it('validates and retains plot commitments and checked orders in alternatives', () => {
    for (const name of ['predict_reveal_plot', 'drag_to_order'] as const) {
      const l = lesson();
      resolve(l).alt_explanations = [alternative(name)];
      const p = player(session(l));
      p.send({ type: 'explain_differently' });
      if (name === 'predict_reveal_plot') {
        const fixture = WIDGET_FIXTURES.predict_reveal_plot.params;
        const values = fixture.points.filter((point) => !point.given).map(() => fixture.y.min);
        expect(p.send({ type: 'widget_input', input: { kind: 'values', values: values.map(() => fixture.y.max + 1) } }).ok).toBe(false);
        expect(p.send({ type: 'widget_input', input: { kind: 'values', values } }).ok).toBe(true);
        expect(p.send({ type: 'widget_input', input: { kind: 'values', values } }).ok).toBe(false);
        p.send({ type: 'explain_differently' });
        p.send({ type: 'explain_differently' });
        expect(p.now()).toMatchObject({ widget: { view: { yours: values, params: { reveal_md: fixture.reveal_md } } } });
      } else {
        const order = WIDGET_FIXTURES.drag_to_order.params.items.map((item) => item.id).reverse();
        expect(p.send({ type: 'widget_input', input: { kind: 'order', order: order.map(() => order[0]!) } }).ok).toBe(false);
        expect(p.send({ type: 'widget_input', input: { kind: 'order', order } }).ok).toBe(true);
        p.send({ type: 'explain_differently' });
        p.send({ type: 'explain_differently' });
        expect(p.now()).toMatchObject({ widget: { view: { last: order, tries: 1 } } });
      }
    }
  });

  it('accepts input only while the alternative widget is showing, with the same input rules', () => {
    const p = player();
    expect(p.now()).not.toHaveProperty('widget');
    expect(p.send({ type: 'widget_input', input: { kind: 'guess', text: 'early' } }).ok).toBe(false);
    expect(p.send({ type: 'explain_differently' })).toMatchObject({ ok: true, observation: { showing: 1 } });
    expect(p.now()).toMatchObject({ type: 'explain', widget: { view: { widget: 'worked_example_stepper', params: { result_md: null, steps: WIDGET_FIXTURES.worked_example_stepper.params.steps.map((_, i) => ({ step_md: null, why_md: null, ...(i > 0 ? { ask: null } : {}) })) } } } });
    expect(p.send({ type: 'commit', text: 'gate' }).ok).toBe(false);
    expect(p.send({ type: 'widget_input', input: { kind: 'order', order: ['w1'] } })).toMatchObject({ ok: false, error: 'That does not fit this step-by-step example.' });
    expect(p.send({ type: 'widget_input', input: { kind: 'guess', text: '' } }).ok).toBe(true);
    expect(p.now()).toMatchObject({ widget: { view: { guesses: [''], params: { steps: expect.arrayContaining([expect.objectContaining({ step_md: WIDGET_FIXTURES.worked_example_stepper.params.steps[0]!.step_md })]) } } } });
  });

  it('keeps two widget states separate across switches and a serialized reload', () => {
    const l = lesson();
    resolve(l).alt_explanations = [alternative(), alternative(), resolve(original()).alt_explanations[0]!];
    const p = player(session(l));
    p.send({ type: 'explain_differently' });
    p.send({ type: 'widget_input', input: { kind: 'guess', text: 'first' } });
    p.send({ type: 'explain_differently' });
    expect(p.now()).toMatchObject({ showing: 2, widget: { view: { guesses: [] } } });
    p.send({ type: 'widget_input', input: { kind: 'guess', text: 'second' } });
    p.send({ type: 'explain_differently' });
    expect(p.now()).not.toHaveProperty('widget');
    expect(p.send({ type: 'widget_input', input: { kind: 'guess', text: 'hidden' } }).ok).toBe(false);
    p.send({ type: 'explain_differently' });
    expect(p.now()).toMatchObject({ showing: 0 });
    expect(p.send({ type: 'widget_input', input: { kind: 'guess', text: 'hidden' } }).ok).toBe(false);
    p.send({ type: 'explain_differently' });
    expect(p.now()).toMatchObject({ showing: 1, widget: { view: { guesses: ['first'] } } });
    p.send({ type: 'explain_differently' });
    expect(p.now()).toMatchObject({ showing: 2, widget: { view: { guesses: ['second'] } } });
  });

  it('lets the learner continue without completing a widget and records no graded attempt', () => {
    const p = player();
    p.send({ type: 'explain_differently' });
    const result = p.send({ type: 'continue' });
    expect(result.ok).toBe(true);
    expect(result).not.toHaveProperty('attempt');
    expect(result).not.toHaveProperty('grade');
    expect(p.now().type).toBe('self_explain');
  });

  it('builds only public plot and ordering fields, and uses the live map for an alternative minimap', () => {
    for (const name of ['predict_reveal_plot', 'drag_to_order', 'concept_minimap'] as const) {
      const l = lesson();
      resolve(l).alt_explanations = [alternative(name)];
      const p = player(session(l));
      p.send({ type: 'explain_differently' });
      const shown = p.now();
      if (shown.type !== 'explain' || !shown.widget) throw new Error('widget missing');
      const view = shown.widget.view;
      if (view.widget === 'predict_reveal_plot') {
        expect(view.params.points.filter((point) => !point.given).every((point) => point.value === null)).toBe(true);
        expect(view.params.reveal_md).toBeNull();
      } else if (view.widget === 'drag_to_order') {
        expect(view.correct).toBeNull();
        expect(view.params.items.every((item) => item.why === null)).toBe(true);
      } else if (view.widget === 'concept_minimap') {
        expect(view.map.focus).toMatchObject({ key: 'n1', title: MINIMAP_FIXTURE_MAP.find((n) => n.key === 'n1')!.title });
      }
    }
  });
});

describe('alternative widgets in content consumers', () => {
  it('preserves alternatives in segment patches and rejects patches with unused graded tasks', () => {
    const l = original();
    const id = resolve(l).id;
    const patch = (widget = alternative()) => ({ issue_id: 'i1', target: 'segment' as const, id, field: 'alt_explanations', value_json: JSON.stringify([widget]) });
    const result = applyLessonPatches(l, [patch()]);
    expect(result.problems).toEqual([]);
    expect(result.lesson && resolve(result.lesson).alt_explanations).toEqual([alternative()]);
    expect(result.lesson && checkLesson(result.lesson, context)).toEqual([]);
    const bad = alternative();
    Object.assign(bad.widget!, { retrieval_prompts: ['e1', 'e2'] });
    expect(applyLessonPatches(l, [patch(bad)]).lesson).toBeNull();
    // A widget is help, not another exercise for the blind solver.
    expect(lessonSolveItems(lesson())).toEqual(lessonSolveItems(original()));
  });

  it('keeps the tutor explanation list textual and stores the full segment in a report case', () => {
    const l = lesson();
    const p = player(session(l));
    p.send({ type: 'explain_differently' });
    const explanations = [{ format: resolve(l).format, content_md: resolve(l).content_md }, ...resolve(l).alt_explanations.map((a) => ({ format: a.format, content_md: a.content_md }))];
    const input = tutorContext({ lessonTitle: l.title, view: p.now(), segmentKind: 'resolve', node: { key: 'n1', title: 'A percentage', kind: 'concept', claim: 'Parts per hundred' }, explanations, exercise: null, withheld: [], feedbackCondition: 'hint_ladder', scope: { in_scope: [], out_of_scope: [] }, minutesElapsed: 1 }, null);
    const shown = (input.lesson as { alt_explanations: Record<string, unknown>[] }).alt_explanations;
    expect(shown[1]).toEqual({ ...explanations[1], used: true });
    expect(shown[1]).not.toHaveProperty('widget');
    const saved = buildEvalCase({ surface: 'lesson', reason: 'broken', note: '', includeAnswer: false, attempt: null, content: { kind: 'segment', itemId: resolve(l).id, versionId: 'v1', item: resolve(l) } });
    expect(saved.content.item).toEqual(resolve(l));
    expect(reportExcerpt(saved.content, 12000)).toBe(resolve(l).content_md);
  });
});
