// The "done when" of the music add-on: every key of a music-theory skill is recomputed by tonal.
// These tests take the Demo music course exactly as the mock engine writes it and run it through
// the same code checks a real lesson gets.
import { describe, expect, it } from 'vitest';
import {
  checkLesson,
  checkTemplate,
  compareKeys,
  computeMusicKey,
  currentCapabilities,
  formatValue,
  isMusicExercise,
  keyAgrees,
  lessonOutput,
  lessonSolveItems,
  lessonToolResults,
  musicMode,
  type LessonOutput,
  type MusicExercise,
} from '@pace/core';
import { demoCourseMap, demoLesson, demoVerify } from './demoContent';
import { MUSIC_TOPICS } from './demoMusic';

const SKILL = { title: 'Music theory basics' };
const caps = currentCapabilities();

/** The first level of the Demo music course, as the course map task would get it. */
function level(): any[] {
  const outline = demoCourseMap({ mode: 'outline', skill: SKILL }) as any;
  return (demoCourseMap({ mode: 'level', skill: SKILL, level_id: 'L1', outline, next_node_number: 1, earlier_nodes: [] }) as any).nodes;
}

/** One Demo lesson per concept, checked as `lesson.build` checks it. */
function lessons(): { node: any; lesson: LessonOutput; issues: string[] }[] {
  return level().map((node) => {
    const plan = [{ node_id: node.id, sequencing: 'example_first' as const, primary_format: 'text' as const, ladder_start: node.kind === 'procedure' ? ('L1' as const) : null, feedback_condition: 'hint_ladder' as const }];
    const lesson = lessonOutput.parse(demoLesson({ skill: SKILL, lesson: { id: 'les1' }, nodes: [node], teaching_plan: plan }));
    const context = { lessonKey: 'les1', nodes: [{ key: node.id, kind: node.kind, hasTemplate: !!node.practice?.variant_template }], plan, capabilities: caps };
    return { node, lesson, issues: checkLesson(lesson, context) };
  });
}
const musicOf = (lesson: LessonOutput): MusicExercise[] => lesson.exercises.filter(isMusicExercise);

describe('the Demo music course', () => {
  it('has the five music concepts, two of them procedures with a music template', () => {
    const nodes = level();
    expect(nodes.map((n) => n.title)).toEqual(MUSIC_TOPICS.map((t) => t.title));
    expect(nodes.map((n) => n.kind)).toEqual(['concept', 'fact', 'procedure', 'procedure', 'concept']);
    const templates = nodes.filter((n) => n.practice?.variant_template).map((n) => n.practice.variant_template);
    expect(templates).toHaveLength(2);
    for (const t of templates) {
      expect(t.answer.kind).toBe('music_theory');
      expect(checkTemplate(t, { supportedKinds: ['math_expr', 'music_theory'] }).problems).toEqual([]);
    }
    // Any other subject still gets the plain sample course.
    const plain = (demoCourseMap({ mode: 'level', skill: { title: 'Percentages' }, level_id: 'L1', outline: demoCourseMap({ mode: 'outline', skill: { title: 'Percentages' } }), next_node_number: 1 }) as any).nodes;
    expect(plain.map((n: any) => n.kind)).toEqual(['concept', 'fact', 'procedure', 'concept']);
    expect(JSON.stringify(plain)).not.toContain('music_theory');
  });

  it('writes lessons that pass every code check', () => {
    for (const { node, issues } of lessons()) expect(issues, node.title).toEqual([]);
  });

  it('has notation to draw and play, theory questions, and ear training', () => {
    const all = lessons().map((l) => l.lesson);
    const assets = all.flatMap((l) => l.segments.flatMap((s) => (s.kind === 'resolve' ? [...s.assets, ...s.alt_explanations.flatMap((a) => a.assets)] : [])));
    expect(assets.filter((a) => a.kind === 'notation').length).toBeGreaterThanOrEqual(5);
    const types = all.flatMap(musicOf).map((e) => e.type);
    expect(types.filter((t) => t === 'music_theory').length).toBeGreaterThanOrEqual(4);
    expect(types.filter((t) => t === 'notation_read').length).toBeGreaterThanOrEqual(3);
    expect(types.filter((t) => t === 'ear_training').length).toBeGreaterThanOrEqual(6);
    // An interval, a chord quality, a short melody and a rhythm are all heard somewhere.
    const heard = all.flatMap(musicOf).filter((e) => e.type === 'ear_training').map((e) => computeMusicKey(e).type);
    expect(new Set(heard)).toEqual(new Set(['interval', 'quality', 'degrees', 'rhythm']));
  });
});

describe('every key is recomputed by code', () => {
  it('each music question\'s stated key is what tonal computes from its call', () => {
    const exercises = lessons().flatMap((l) => musicOf(l.lesson));
    expect(exercises.length).toBeGreaterThanOrEqual(15);
    for (const e of exercises) {
      const computed = computeMusicKey(e);
      expect(keyAgrees(computed, e.answer.key, musicMode(e)), `${e.prompt_md} → ${formatValue(computed)}`).toBe(true);
      // The stated key is also, to the letter, how code writes the answer: nothing is lost in the wording.
      expect(formatValue(computed)).toBe(e.answer.key);
    }
  });

  it('the reviewer is told what code checked', () => {
    const { lesson, node } = lessons()[2]!;
    const results = lessonToolResults(lesson, { lessonKey: 'les1', nodes: [{ key: node.id, kind: node.kind, hasTemplate: true }], plan: [], capabilities: caps });
    expect(results.music_keys).toContain('recomputed by a whitelisted tonal call');
  });

  it('refuses a lesson whose stated key disagrees with the computed one', () => {
    const { node, lesson } = lessons()[4]!; // Major and minor triads
    const context = { lessonKey: 'les1', nodes: [{ key: node.id, kind: node.kind, hasTemplate: false }], plan: [], capabilities: caps };
    const wrong = (find: (e: MusicExercise) => boolean, key: string): string[] => {
      const copy = structuredClone(lesson);
      const e = musicOf(copy).find(find)!;
      e.answer.key = key;
      return checkLesson(copy, context).filter((i) => i.includes('disagrees'));
    };
    const spell = (e: MusicExercise) => e.answer.call.startsWith('chord_notes');
    // A plainly wrong key: D major spelled with F natural.
    expect(wrong(spell, 'D F A')).toEqual([expect.stringMatching(/answer\.key: "D F A" disagrees with what code computes for chord_notes\('D', 'major'\), which is "D F# A"/)]);
    // The right sound under the wrong name is still a wrong key for a written question.
    expect(wrong(spell, 'D Gb A')).toHaveLength(1);
    // The notes in the wrong order.
    expect(wrong(spell, 'F# D A')).toHaveLength(1);
    // A chord on the staff named as the wrong quality.
    expect(wrong((e) => e.type === 'notation_read', 'minor')).toEqual([expect.stringMatching(/"minor" disagrees.*which is "major"/)]);
    // What is heard, named wrongly.
    expect(wrong((e) => e.type === 'ear_training', 'augmented')).toHaveLength(1);
    // And the lesson as written has no such complaint.
    expect(checkLesson(lesson, context)).toEqual([]);
  });

  it('refuses a call that is not on the whitelist, cannot be read, or reads a note that is not there', () => {
    const { node, lesson } = lessons()[0]!; // Intervals
    const context = { lessonKey: 'les1', nodes: [{ key: node.id, kind: node.kind, hasTemplate: false }], plan: [], capabilities: caps };
    const withCall = (find: (e: MusicExercise) => boolean, call: string): string => {
      const copy = structuredClone(lesson);
      musicOf(copy).find(find)!.answer.call = call;
      return checkLesson(copy, context).join('\n');
    };
    const written = (e: MusicExercise) => e.type === 'music_theory';
    expect(withCall(written, "Note.transpose('D', '3M')")).toContain('answer.call:');
    expect(withCall(written, "transpose('D', 'major third'); process.exit(1)")).toContain('answer.call:');
    expect(withCall(written, "evaluate('1+1')")).toContain('is not one of the music calls');
    expect(withCall(written, 'transpose(e1, e2)')).toContain('nothing here is called "e1"');
    expect(withCall((e) => e.type === 'notation_read', 'interval_between(e1, e7)')).toContain('nothing here is called "e7"');
  });

  it('refuses notation that cannot be drawn, and ear-training choices that do not hold exactly one right answer', () => {
    const { node, lesson } = lessons()[0]!;
    const context = { lessonKey: 'les1', nodes: [{ key: node.id, kind: node.kind, hasTemplate: false }], plan: [], capabilities: caps };
    const change = (edit: (copy: LessonOutput) => void): string => {
      const copy = structuredClone(lesson);
      edit(copy);
      return checkLesson(copy, context).join('\n');
    };
    const ear = (copy: LessonOutput) => copy.exercises.find((e) => e.type === 'ear_training') as Extract<MusicExercise, { type: 'ear_training' }>;
    expect(change((c) => { ear(c).sound.events[0]!.notes = ['C1']; })).toContain('outside C2 to C7');
    expect(change((c) => { ear(c).choices = ['minor third', 'perfect fifth']; })).toContain('exactly one choice must be the computed key');
    // In ear training a second name for the same sound is a second right answer.
    expect(change((c) => { ear(c).choices = ['major third', 'diminished fourth', 'perfect fifth']; })).toContain('found 2');
    expect(change((c) => { ear(c).choices = ['major third', 'loud']; })).toContain('can\'t be read as an interval');
    expect(change((c) => { ear(c).choices = ['major third']; })).toContain('at least two choices');
    const resolve = (copy: LessonOutput) => copy.segments.find((s) => s.kind === 'resolve') as Extract<LessonOutput['segments'][number], { kind: 'resolve' }>;
    expect(change((c) => { resolve(c).assets[0]!.content = 'X:1\nK:C\nCEG'; })).toContain('a notation asset\'s content is a notation spec as JSON');
    expect(change((c) => { resolve(c).assets[0]!.content = JSON.stringify({ clef: 'treble', key: 'C', meter: null, tempo: 80, events: [{ notes: ['C4'], duration: 'q' }], abc: '%%text <script>' }); })).toContain('a notation asset');
  });
});

describe('the blind solve', () => {
  it('gives the solver the staff and the sound in words, never the key or the call', () => {
    for (const { lesson } of lessons()) {
      const items = lessonSolveItems(lesson);
      for (const e of musicOf(lesson)) {
        const item = items.find((i) => i.item_id === e.id)!;
        expect(JSON.stringify(item)).not.toContain(e.answer.call);
        expect(item).not.toHaveProperty('answer');
        if (e.type === 'music_theory') expect(item.music_md).toBeUndefined();
        if (e.type === 'notation_read') expect(item.music_md).toMatch(/^What the learner sees on the staff, in words: Treble clef/);
        if (e.type === 'ear_training') expect(item.music_md).toMatch(/^What the learner hears, in words: /);
        expect(item.answer_format).toContain('Reply with the answer alone on the first line.');
      }
    }
  });

  it('compares the solver\'s answers with the computed keys: the demo solver matches every one', () => {
    for (const { lesson } of lessons()) {
      const solved = demoVerify({ mode: 'solve', solve_items: lessonSolveItems(lesson) }) as { resolutions: { item_id: string; my_answer_md: string }[] };
      const compared = compareKeys(lesson, solved.resolutions);
      for (const e of musicOf(lesson)) expect(compared.find((c) => c.item_id === e.id)?.agreement, e.prompt_md).toBe('match');
    }
  });

  it('flags a solver that disagrees, and asks for judgment when its answer cannot be read', () => {
    const { lesson } = lessons()[4]!;
    const e = musicOf(lesson).find((x) => x.answer.call.startsWith('chord_notes'))!;
    expect(compareKeys(lesson, [{ item_id: e.id, my_answer_md: 'D F# A' }])[0]!.agreement).toBe('match');
    expect(compareKeys(lesson, [{ item_id: e.id, my_answer_md: '**D F# A**\n\nRoot, major third, perfect fifth.' }])[0]!.agreement).toBe('match');
    expect(compareKeys(lesson, [{ item_id: e.id, my_answer_md: 'D F A' }])[0]!.agreement).toBe('mismatch');
    expect(compareKeys(lesson, [{ item_id: e.id, my_answer_md: 'The triad has a root, a third and a fifth.' }])[0]!.agreement).toBe('needs_judgment');
  });
});
