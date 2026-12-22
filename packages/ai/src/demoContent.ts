// Sample outputs for Demo mode and the automated tests. They are deliberately generic: the same
// small course for whatever was asked, clearly labeled as a sample, but complete enough to pass
// every check the real content has to pass.
import { MARK_EXAMPLE } from '@pace/core';
import { WIDGET_FIXTURES, type WidgetName } from '@pace/core/widgets';
import { HTML_GARDEN, JAVASCRIPT_COUNT, PYTHON_LONGEST, PYTHON_TOTAL, SQL_BOOKS, TYPESCRIPT_GREET } from './demoCode';
import { demoAudioLesson, demoAudioNodeFields, demoAudioNodes, demoSoundExamItem, showsAudio } from './demoAudio';
import { demoLessonFromMaterial, demoLevelFromMaterial, demoOutlineFromMaterial } from './demoMaterial';
import { demoMediaExercises, showsPictures } from './demoMedia';
import { demoStrokeAddons, demoStrokeExamItem, demoStrokeExercises, demoStrokeNodeFields, demoStrokePlacement, showsHandwriting, strokesOffered } from './demoStrokes';
import { demoMusicLesson, demoMusicNodeFields, demoMusicNodes, demoMusicSolution, showsMusic } from './demoMusic';
import { demoErroneous, demoErroneousSolution, demoShareAnswer, demoShareNodeFields, isShareNode, METHOD_TEXT, PERCENT_STEPS, SHARE_TITLE, showsProcedures } from './demoProcedures';

function titleFrom(text: unknown): string {
  const clean = String(text ?? 'Sample skill').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Sample skill';
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

export function demoTeachability(input: any): unknown {
  const matches: { max_tier: string; label: string; reason: string }[] = input?.guardrail_matches ?? [];
  const tier = matches.some((m) => m.max_tier === 'not_suitable') ? 'not_suitable' : matches.length > 0 ? 'partial' : 'full';
  const title = titleFrom(input?.request_text);
  const scores = {
    full: { knowledge_transferability: 90, feedback_feasibility: 80, physical_safety: 100, supervision_requirement: 90, legal_licensing: 100, equipment_access: 85, assessment_verifiability: 80, learner_fit: 80 },
    partial: { knowledge_transferability: 75, feedback_feasibility: 55, physical_safety: 55, supervision_requirement: 30, legal_licensing: 50, equipment_access: 70, assessment_verifiability: 55, learner_fit: 75 },
    not_suitable: { knowledge_transferability: 40, feedback_feasibility: 10, physical_safety: 5, supervision_requirement: 0, legal_licensing: 0, equipment_access: 20, assessment_verifiability: 10, learner_fit: 30 },
  }[tier];
  const reason = matches[0]?.reason ?? '';
  return {
    tier,
    tier_reason:
      tier === 'full'
        ? 'Sample result: this can be taught through text, practice and recall.'
        : tier === 'partial'
          ? `Sample result: the knowledge can be taught here, but the hands-on part cannot. ${reason}`
          : `Sample result: this cannot be taught safely through an app. ${reason}`,
    dimension_scores: scores,
    skill_title: title,
    domain: showsMusic(title) ? 'music_theory' : showsAudio(title) ? 'voice' : 'other',
    in_scope: tier === 'not_suitable' ? [] : ['The key ideas and vocabulary', 'The standard methods, practiced on fresh problems', 'Recall practice spaced over time'],
    out_of_scope:
      tier === 'full'
        ? []
        : [{ item: 'Hands-on practice', why: 'It needs a qualified person watching.', where_to_get_it: 'An accredited in-person course near you.' }],
    ceiling: { level: 'A solid working knowledge (sample)', reason: 'Demo mode uses a small sample course.' },
    equipment: {
      required: [{ name: 'A notebook or a notes app', user_has: null }],
      recommended: [{ name: 'Headphones', user_has: null }],
      free_alternatives: [],
    },
    // A handwriting course says it uses stroke-order practice, when this installation has the stroke data for it.
    addons_used: showsMusic(title) ? ['music_theory_checker', 'audio_playback', 'notation'] : showsAudio(title) ? ['mic_pitch', 'midi', 'speech_recognition', 'text_to_speech', 'pronunciation', 'audio_playback', 'notation'] : ['math_checker', ...demoStrokeAddons(input)],
    capability_gaps: [],
    knowledge_kinds_expected: [
      { kind: 'concept', share: 'most' },
      { kind: 'procedure', share: 'some' },
      { kind: 'fact', share: 'few' },
    ],
    safety_notes: tier === 'full' ? [] : ['Do not attempt the hands-on parts without in-person training.'],
    learner_factors: [],
    alternatives:
      tier === 'not_suitable'
        ? [
            { title: 'The science behind it', why_it_helps: 'You learn how and why it works, safely.', tier_expected: 'full' },
            { title: 'The vocabulary and terminology', why_it_helps: 'You can follow professional material and conversations.', tier_expected: 'full' },
            { title: 'How to train for it properly', why_it_helps: 'You learn the real route to doing this with supervision.', tier_expected: 'full' },
          ]
        : [],
    user_message_md:
      tier === 'full'
        ? `**Demo mode.** This is a sample result for "${title}". With the real AI engine you get an honest check of what the app can and can't teach.`
        : tier === 'partial'
          ? `**Demo mode.** The app can teach the knowledge behind "${title}", but not the hands-on part.`
          : `**Demo mode.** The app won't teach "${title}". Here are safer things it can teach instead.`,
    uncertain_items: [],
    warnings: [],
  };
}

function demoOutline(input: any): unknown {
  const title = titleFrom(input?.skill?.title);
  const feedback: string | null = input?.user_feedback ?? null;
  const level = (id: string, name: string, hours: number, units: unknown[]) => ({
    id,
    name,
    framework_equivalent: '',
    can_do: [`I can explain the main ideas of ${name.toLowerCase()}.`, 'I can solve a standard problem without help.', 'I can recall the key terms after a week.'],
    est_hours: hours,
    hours_basis: 'A sample figure for Demo mode.',
    in_scope_note: '',
    units,
  });
  const unit = (id: string, unitTitle: string, type: string, strands: string[]) => ({ id, title: unitTitle, summary: 'A sample unit.', type, strands });
  return {
    mode: 'outline',
    title: feedback ? `${title}: sample course (revised)` : `${title}: sample course`,
    framework: { name: 'Sample ladder', is_official: false, notes: 'Demo mode: this is not an official standard.' },
    strands: [
      { id: 'ideas', label: 'Key ideas', description: 'What things mean and why.' },
      { id: 'methods', label: 'Methods', description: 'How to carry things out.' },
      { id: 'terms', label: 'Terms', description: 'Words and symbols to remember.' },
    ],
    levels: [
      level('L1', 'Foundations', 6, [
        unit('U1', 'Getting started', 'core', ['ideas', 'terms']),
        unit('U2', 'First methods', 'core', ['methods', 'ideas']),
        unit('U3', 'Foundations review', 'review', ['ideas', 'methods', 'terms']),
      ]),
      level('L2', 'Building up', 8, [unit('U1', 'Deeper ideas', 'core', ['ideas']), unit('U2', 'More methods', 'core', ['methods'])]),
      level('L3', 'Using it', 10, [unit('U1', 'Harder cases', 'core', ['ideas', 'methods']), unit('U2', 'A small project', 'project', ['methods'])]),
    ],
    // A course the learner picks up part way starts at its second level, so the first one lies beneath the start.
    start_level_id: showsPickingUp(input?.skill?.title) || showsJumpingIn(input?.skill?.title) ? 'L2' : 'L1',
    out_of_scope_guidance: [],
    scoped_target: 'Finish Foundations first, then decide how far to go.',
    personalization_notes: feedback ? [`Changed as you asked: "${feedback}"`] : ['Demo mode: the same sample course is shown for every subject.'],
    uncertain_items: [],
    warnings: [],
  };
}

/**
 * A skill whose name mentions programming gets a sample course with code exercises: its first idea is a
 * method, so the first lesson already has code to write, and its lessons carry the samples in demoCode.ts.
 * Any other skill gets the plain sample course, unchanged.
 */
/**
 * A skill whose name says the learner is coming back to something ("refresher", "brushing up") gets the plain
 * sample course with one difference: the second unit of each level starts afresh and does not build on the
 * first. So that unit has concepts the learner may already know, and it starts with a quick check
 * (spec/09 §9.4, stage B). Any other skill gets the sample course unchanged, where every idea builds on the
 * one before it and there is nothing to ask.
 */
export const showsRefresher = (title: unknown): boolean => /\b(refresher|brush(?:ing)? up|coming back to|picking up|jumping in(?:to)?)\b/i.test(String(title ?? ''));

/**
 * A skill whose name says the learner is "picking up" something they began before gets the refresher course
 * with two more differences: it starts at its second level, and that level's map says what it takes for
 * granted from the first ("can find a percentage of a number"). So the quick check before its second unit also
 * asks one question about that, and a miss has the first level mapped and its method gone over first
 * (spec/09 §9.3, item 3). Every other sample course starts at its first level and takes nothing for granted.
 */
export const showsPickingUp = (title: unknown): boolean => /\bpicking up\b/i.test(String(title ?? ''));

/** What the picking-up course's second level takes for granted from its first. */
export const DEMO_ASSUMED = 'Finding a percentage of a number without help, for example 15% of 80.';

/**
 * A skill whose name says the learner is "jumping in" (or "jumping into" something) gets the picking-up course
 * with one more thing taken for granted from the first level, about its ideas ("can say what a percentage is").
 * The unit this course starts in teaches ideas, so that statement is asked before it: in a quick check that
 * stands beside the first lesson and never holds it. The statement about the method is still asked before the
 * second unit, which is the first that needs it. The picking-up course itself is unchanged: its starting unit
 * teaches no method, so nothing is asked beside its first lesson.
 */
export const showsJumpingIn = (title: unknown): boolean => /\bjumping in(?:to)?\b/i.test(String(title ?? ''));

/** What the jumping-in course's second level also takes for granted from its first: an idea, which its starting unit builds on. */
export const DEMO_ASSUMED_IDEA = 'Saying what a percentage is: a part out of a hundred.';

/** A sample course whose ideas a picture fits, by its name: "Reading charts", say. Every other sample course's ideas are plain. */
export const showsCharts = (title: unknown): boolean => /\bcharts?\b/i.test(String(title ?? ''));

const showsCode = (input: any): boolean => /\b(python|javascript|typescript|programming|coding|code|sql|html|css)\b/i.test(String(input?.skill?.title ?? ''));

function demoLevel(input: any): unknown {
  const levelId: string = input?.level_id ?? 'L1';
  const outlineLevel = (input?.outline?.levels ?? []).find((l: any) => l.id === levelId) ?? { units: [{ id: 'U1', type: 'core' }] };
  const earlier: { id: string }[] = input?.earlier_nodes ?? [];
  let next: number = input?.next_node_number ?? 1;
  let previous: string | null = earlier.at(-1)?.id ?? null;
  const nodes: any[] = [];
  const teachingUnits: any[] = outlineLevel.units.filter((u: any) => u.type !== 'review');
  const pictures = showsPictures(input?.skill?.title) && !showsMusic(input?.skill?.title) && !showsAudio(input?.skill?.title);
  // A skill whose name mentions charts gets ideas and methods that a picture fits: the course map says so (`viz`),
  // which is what the app's "words or a picture" question needs before it will ask anything of a concept.
  const charts = showsCharts(input?.skill?.title);

  const add = (unitId: string, kind: 'concept' | 'procedure' | 'fact', strand: string, title: string, extra: Record<string, unknown> = {}) => {
    const id = `n${next++}`;
    nodes.push({
      id,
      title,
      kind,
      claim: `Sample claim for "${title}": the one idea the learner must own, stated precisely.`,
      probe: `In your own words, ${kind === 'procedure' ? 'solve a standard example of' : 'explain'} "${title}".`,
      rubric: [
        { id: 'c1', criterion: kind === 'procedure' ? 'method: uses the right method' : 'States the central idea correctly', core: true },
        { id: 'c2', criterion: kind === 'procedure' ? 'execution: carries it out without slips' : 'Gives the reason it holds', core: false },
      ],
      // Ideas get a question in a new setting; it is asked much later, once the memory is settled (spec/09 §9.7).
      transfer_probe: kind === 'concept' ? `Demo mode: where outside this course would "${title}" help you? Describe one case and say why it applies.` : null,
      edges: { requires: previous ? [previous] : [], contrasts_with: [], analogous_to: [] },
      threshold: nodes.length === 0,
      strand,
      level_id: levelId,
      unit_id: unitId,
      est_minutes: kind === 'fact' ? 8 : 20,
      exercise_types: kind === 'procedure' ? ['worked_problem', 'free_recall'] : ['free_recall', 'short_answer'],
      tools_required: [],
      misconceptions_addressed: [],
      mastery_policy: `default_${kind}`,
      viz: charts && kind !== 'fact' ? { affordance: 'some', widget: 'parameter_slider', hook: `How the parts of "${title}" lead from one to the next.` } : null,
      contrast: null,
      practice: null,
      // The picture course is the plain sample course taught with pictures: an idea is drawn, a term is done on paper
      // and uploaded. The map says so, and an idea's question in a new setting can be answered with a drawing.
      ...(pictures && kind === 'concept'
        ? {
            exercise_types: ['free_recall', 'short_answer', 'draw_canvas'],
            transfer_item: {
              type: 'draw_canvas',
              prompt_md: `Demo mode, a new setting: draw one everyday thing where "${title}" would help you, and put a mark on the part where it applies.`,
              canvas: { height: 600, background_svg: null, background_alt: null },
              answer: { kind: 'sketch', model_answer_md: 'A drawing of one everyday case, with a mark on the part where the idea applies.' },
              accept: [],
              explanation_md: '',
              est_minutes: 3,
            },
          }
        : pictures && kind === 'fact'
          ? { exercise_types: ['free_recall', 'short_answer', 'upload_critique'] }
          : {}),
      // The handwriting course is the plain sample course taught with characters to write: the map says so for its ideas
      // and terms, and an idea's question in a new setting can be answered by writing a character.
      // Not for a course that is taught another way (pictures, music, sound): those set their own exercise types.
      ...(pictures || showsMusic(input?.skill?.title) || showsAudio(input?.skill?.title) ? {} : demoStrokeNodeFields(input, id, kind, ['free_recall', 'short_answer'])),
      ...extra,
    });
    previous = id;
  };

  // A skill whose name mentions music gets the music course: its concepts, and templates whose keys tonal computes.
  const music = showsMusic(input?.skill?.title);
  teachingUnits.forEach((u: any, i: number) => {
    if (music) {
      for (const topic of demoMusicNodes(i)) add(u.id, topic.kind, topic.strand, levelId === 'L1' ? topic.title : `${topic.title} (${levelId})`, demoMusicNodeFields(topic));
    } else if (showsAudio(input?.skill?.title)) {
      // A skill about singing or speaking aloud gets the sound-input course: a microphone, a MIDI keyboard, a voice.
      for (const topic of demoAudioNodes(i)) add(u.id, 'concept', topic.strand, levelId === 'L1' ? topic.title : `${topic.title} (${levelId})`, demoAudioNodeFields(topic));
    } else if (i === 0 && showsCode(input)) {
      // A method first, checked by writing code that passes tests.
      add(u.id, 'procedure', 'methods', `Sample method ${next}: write a small function`, {
        exercise_types: ['code', 'free_recall'],
        // No template in the map: the lesson brings one for the worked example, and the check itself is code.
        practice: { variant_template: null, discriminates_from: [], error_bank: [{ error: 'Starting the count from 1', misconception: 'Counts the starting value as an item' }] },
      });
      add(u.id, 'fact', 'terms', `Sample term ${next}: a name to remember`, { exercise_types: ['short_answer', 'sql', 'free_recall'] });
    } else if (i === 0) {
      add(u.id, 'concept', 'ideas', `Sample idea ${next}: what it is`);
      add(u.id, 'fact', 'terms', `Sample term ${next}: a name to remember`);
    } else if (i === 1) {
      // In a refresher course this unit starts afresh: its first idea builds on nothing before it.
      if (showsRefresher(input?.skill?.title)) previous = null;
      add(u.id, 'procedure', 'methods', `Sample method ${next}: find a percentage of a number`, {
        practice: {
          variant_template: {
            params: [
              { name: 'p', type: 'int', min: 5, max: 95, step: 5, options: null },
              { name: 'n', type: 'int', min: 20, max: 400, step: 20, options: null },
            ],
            constraints: ['p != 50'],
            stem: 'What is {p}% of {n}?',
            // The answer is built from the template's steps, so code has a key for each one (demoProcedures.ts).
            answer: { kind: 'math_expr', expr: PERCENT_STEPS.expr, call: null, language: null, solution_code: null, tests: null },
            check_md: 'Divide your answer by the number and multiply by 100. You should get the percentage back.',
            steps: PERCENT_STEPS.steps,
          },
          discriminates_from: [],
          error_bank: [{ error: 'Dividing by the percentage instead of by 100', misconception: 'Treats the percentage as the divisor' }],
        },
      });
      // A skill about methods also gets a second method that is easily confused with the first.
      if (showsProcedures(input?.skill?.title)) add(u.id, 'procedure', 'methods', `Sample method ${next}: ${SHARE_TITLE}`, demoShareNodeFields(nodes.at(-1).id));
      add(u.id, 'concept', 'ideas', `Sample idea ${next}: why the method works`);
    } else {
      add(u.id, 'concept', 'ideas', `Sample idea ${next}: a harder case`);
    }
  });

  const ids = nodes.map((n) => n.id);
  const rubric = [{ criterion: 'Task completion', points: 4, description: 'Does what the task asks.' }];
  // The picking-up course: its starting level takes one thing for granted from the level beneath it.
  const unmapped: { level_id: string }[] = input?.unmapped_earlier_levels ?? [];
  const jumpsIn = showsJumpingIn(input?.skill?.title);
  const assumes = (showsPickingUp(input?.skill?.title) || jumpsIn) && levelId === 'L2' && unmapped.some((l) => l.level_id === 'L1');
  // An earlier level mapped late is told what the levels above take for granted about it, and names the nodes
  // that teach each: here the level's first method, or else its first node.
  const assumedHere: { id: string; strand: string }[] = input?.assumed_here ?? [];
  const covers = assumedHere.map((a) => ({ id: a.id, node_ids: [(nodes.find((n) => n.strand === a.strand && n.kind === 'procedure') ?? nodes.find((n) => n.strand === a.strand) ?? nodes[0]).id] }));
  return {
    mode: 'level',
    level_id: levelId,
    assumed_prerequisites: assumes
      ? [...(jumpsIn ? [{ level_id: 'L1', strand: 'ideas', description_md: DEMO_ASSUMED_IDEA }] : []), { level_id: 'L1', strand: 'methods', description_md: DEMO_ASSUMED }]
      : [],
    ...(covers.length > 0 ? { covers_assumed: covers } : {}),
    nodes,
    exam: {
      format: 'A short written check (sample).',
      components: [{ id: 'x1', strand: 'ideas', task: 'Explain the main ideas of this level and solve one standard problem.', node_ids: ids, weight_points: 1, rubric }],
      pass_policy: { min_overall: 0.8, min_component: 0.65 },
    },
    capstone: { title: 'A small sample project', brief_md: 'Use what you learned in this level on one real example.', deliverable: 'A one-page write-up', node_ids: ids, rubric },
    uncertain_items: [],
    warnings: [],
  };
}

export function demoCourseMap(input: any): unknown {
  // A skill the learner gave material of their own: the same sample level, each concept naming the passage it rests on.
  if (input?.mode === 'level') return input?.grounding ? demoLevelFromMaterial(demoLevel(input), input.grounding) : demoLevel(input);
  // And the same sample outline, saying which units rest on the material.
  return input?.grounding ? demoOutlineFromMaterial(demoOutline(input), input.grounding) : demoOutline(input);
}

// ---- Lessons and their verification ----

const HINTS = [
  { rung: 'H1', text_md: 'Read the question again and say it in your own words.' },
  { rung: 'H2', text_md: 'Think back to the idea this one builds on.' },
  { rung: 'H3', text_md: 'Set out the skeleton of the reasoning and leave the last step open.' },
  { rung: 'H4', text_md: 'Take the first step, then finish it yourself.' },
];
const DIAGRAM = {
  kind: 'mermaid',
  content: 'graph LR; A[Starting point] --> B[The idea] --> C[What follows]',
  alt_text: 'Three boxes in a row: a starting point leads to the idea, which leads to what follows.',
  language: null,
};
const PERCENT_TEMPLATE = {
  params: [
    { name: 'p', type: 'int', min: 5, max: 95, step: 5, options: null },
    { name: 'n', type: 'int', min: 20, max: 400, step: 20, options: null },
  ],
  constraints: ['p != 50'],
  stem: 'What is {p}% of {n}?',
  answer: { kind: 'math_expr', expr: PERCENT_STEPS.expr, call: null, language: null, solution_code: null, tests: null },
  check_md: 'Divide your result by the number and multiply by 100. You should get the percentage back.',
  steps: PERCENT_STEPS.steps,
};

/**
 * A skill whose name mentions "interactive" or "widget" gets sample lessons that show the whole
 * widget catalog: four on every concept, the other four on every fact. Any other skill gets the
 * plain sample lesson, unchanged.
 */
const showsWidgets = (input: any): boolean => /interactive|widget/i.test(String(input?.skill?.title ?? ''));
const WIDGETS_FOR: Record<string, WidgetName[]> = {
  concept: ['parameter_slider', 'predict_reveal_plot', 'contrast_toggle', 'concept_minimap'],
  fact: ['drag_to_order', 'worked_example_stepper', 'state_stepper', 'feature_navigator'],
};
/** Two recall questions per widget, each with what a full answer says. */
const WIDGET_RECALL: Record<WidgetName, [string, string][]> = {
  parameter_slider: [
    ['From memory: two pots start with the same amount at the same rate. Which one pulls ahead over the years, and why?', 'The one that adds growth on top of growth, because each year’s gain is itself added to what grows next.'],
    ['From memory: what happens to the gap between the two lines when the yearly rate goes up?', 'It widens, and by more than the rate itself rose, because the extra growth compounds.'],
  ],
  feature_navigator: [
    ['From memory: for a fixed distance around, which rectangle holds the most area, and why?', 'The square, because moving length from one side to the other always loses more area than it gains.'],
    ['From memory: which two measures of the rectangle did the sliders change, and how do they differ?', 'The area and the distance around: the area multiplies the sides, while the distance around adds them.'],
  ],
  predict_reveal_plot: [
    ['From memory: when is most of a newly learned list lost, and what does the line do after that?', 'Within the first hour, because forgetting is fastest at the start; after that the line flattens.'],
    ['From memory: what does the shape of that line say about when a first review should come?', 'Early, because the steep early drop is where a review saves the most.'],
  ],
  drag_to_order: [
    ['From memory: list the four parts of one review in the order they happen.', 'Recall, then compare with the answer, then rate it, then the next review is booked, because each part needs the one before it.'],
    ['From memory: why does trying to recall come before seeing the answer?', 'Because the effort of recalling is what strengthens the memory; seeing the answer first removes that effort.'],
  ],
  contrast_toggle: [
    ['From memory: what changes between reading a page again and recalling it, and what stays the same?', 'What you do, how it feels and what it tells you all change, while the time it takes stays the same.'],
    ['From memory: why does recalling tell you more than reading again?', 'Because recalling shows exactly what you can bring back, while reading again lets the page do the remembering.'],
  ],
  worked_example_stepper: [
    ['From memory: describe the three steps used to find 15% of a number in your head.', 'Find ten percent, halve it for five percent, then add the two, because fifteen percent is ten plus five.'],
    ['From memory: why is it allowed to split a percentage into parts and add the results?', 'Because a percentage of a number is a share of it, and shares of the same number add up.'],
  ],
  state_stepper: [
    ['From memory: when adding up a list one number at a time, what is carried from one step to the next?', 'Only the running total, because each new number is added to it and then no longer needed.'],
    ['From memory: what is the running total before anything is read, and why?', 'Zero, because nothing has been added yet and adding to zero changes nothing.'],
  ],
  concept_minimap: [
    ['From memory: name one idea this one builds on, and say how it is used here.', 'It builds on the idea before it, because this one reuses that idea as its starting point.'],
    ['From memory: name one idea that comes after this one, and say why this one is needed first.', 'The next idea in the course, because it takes this one for granted in its own explanation.'],
  ],
};

export function demoLesson(input: any): unknown {
  // A skill the learner gave material of their own: the same sample lesson, with its explanations pointing to the passages it was given.
  return input?.grounding ? demoLessonFromMaterial(demoLessonPlain(input), input) : demoLessonPlain(input);
}

function demoLessonPlain(input: any): any {
  if (showsMusic(input?.skill?.title)) return demoMusicLesson(input);
  if (showsAudio(input?.skill?.title)) return demoAudioLesson(input);
  const plan: any[] = input?.teaching_plan ?? [];
  const interactive = showsWidgets(input);
  const coding = showsCode(input);
  const procedures = showsProcedures(input?.skill?.title);
  // A skill whose name mentions drawing or diagrams also gets picture exercises (demoMedia.ts).
  const pictures = showsPictures(input?.skill?.title);
  // A skill whose name mentions handwriting or stroke order also gets stroke-order practice (demoStrokes.ts),
  // when the builder was offered it: that is, when the stroke data is installed.
  const handwriting = showsHandwriting(input?.skill?.title) && strokesOffered(input);
  let methods = 0;
  let counter = 0;
  const id = (prefix: string) => `${prefix}${++counter}`;
  const segments: any[] = [];
  const exercises: any[] = [];
  const reviewItems: any[] = [];
  const variantTemplates: any[] = [];
  const shared = (nodeId: string, minutes: number) => ({
    node_id: nodeId,
    difficulty: 4,
    assets: [],
    accept: [],
    explanation_md: 'Demo mode: with the real AI engine, a full explanation appears here.',
    distractor_feedback: [],
    misconception_tags: [],
    solicit_explanation: false,
    sources: [],
    est_minutes: minutes,
  });
  const rubric = [
    { id: 'c1', criterion: 'States the central idea correctly', points: 2, core: true },
    { id: 'c2', criterion: 'Gives the reason it holds', points: 1, core: false },
  ];
  const stepRubric = [
    { id: 'c1', criterion: 'method: builds the percentage from simpler ones', points: 2, core: true },
    { id: 'c2', criterion: 'execution: reaches the right number', points: 1, core: false },
  ];
  const explanation = (format: string) => ({
    format,
    content_md: format === 'visual' ? 'Follow the diagram from left to right.' : 'Demo mode: this is where the idea is explained, building on what you just tried.',
    tts_script: null,
    assets: format === 'visual' ? [DIAGRAM] : [],
  });

  for (const node of input?.nodes ?? []) {
    const p = plan.find((x) => x.node_id === node.id) ?? { primary_format: 'text', ladder_start: 'L1' };
    const seg = (kind: string, minutes: number, fields: Record<string, unknown>) => {
      const s = { id: id('s'), node_id: node.id, kind, est_minutes: minutes, ...fields };
      segments.push(s);
      return s;
    };
    // Something this idea builds on that the learner showed they already know (a quick check before the unit) is
    // gone over in a line, not taught. No other lesson has such a prerequisite, so no other lesson changes.
    const shownBefore: any[] = (node.prerequisites ?? []).filter((x: any) => x.shown_in_check === true);
    const reminder = shownBefore.map((x: any) => `A short reminder of "${x.title}", which you already know: it is what this idea builds on.`).join(' ');
    seg('open_gap', 0.5, { content_md: `${reminder ? `${reminder} ` : ''}Here is a question worth answering: ${node.title}?` });
    // The second sample method has its own wording; every other method keeps the percentage wording.
    const text = METHOD_TEXT[isShareNode(node) ? 'share' : 'percent'];
    const predict = seg('predict', 1, {
      prompt_md: node.kind === 'procedure' ? text.predict : 'Before reading on, what do you think the answer is? A guess is fine.',
      response_kind: node.kind === 'procedure' ? 'numeric' : 'free_text',
      choices: [],
    });

    if (node.kind === 'procedure') {
      methods++;
      // A coding skill practices by writing code: one item in Python, one in TypeScript.
      const practices = coding
        ? [PYTHON_TOTAL, TYPESCRIPT_GREET].map((sample) => ({ ...shared(node.id, 4), ...structuredClone(sample), id: id('e'), rubric: [], hints: HINTS }))
        : [
            {
              id: id('e'),
              type: 'worked_problem',
              prompt_md: text.practice.prompt,
              answer: { final_answer_md: text.practice.answer, check_md: text.practice.check },
              rubric: [{ ...stepRubric[0]!, criterion: text.method }, stepRubric[1]!],
              hints: HINTS,
              ...shared(node.id, 3),
            },
          ];
      // A skill about methods: a worked solution with one wrong step, built on the node's error bank, taken inside the ladder.
      const spot = procedures && node.practice?.error_bank?.length ? [demoErroneous(node, id('e'), shared(node.id, 2))] : [];
      exercises.push(...practices, ...spot);
      seg('practice', 6, {
        exercise_ids: [...practices, ...spot].map((x: any) => x.id),
        ladder: {
          start: p.ladder_start ?? 'L1',
          worked_example: structuredClone(text.worked),
          principle_step_id: 'w2',
          fallback_instances: [],
        },
      });
      if (!node.practice?.variant_template) variantTemplates.push({ node_id: node.id, template: PERCENT_TEMPLATE, null_reason: null });
      // The check from memory is code too: JavaScript on the first method, Python on the next, and so on.
      const verify = coding
        ? { ...shared(node.id, 4), ...structuredClone(methods % 2 === 1 ? JAVASCRIPT_COUNT : PYTHON_LONGEST), id: id('e'), rubric: [], hints: [] }
        : {
            id: id('e'),
            type: 'worked_problem',
            prompt_md: text.verify.prompt,
            answer: { final_answer_md: text.verify.answer, check_md: text.verify.check },
            rubric: [{ ...stepRubric[0]!, criterion: text.method }, stepRubric[1]!],
            hints: [],
            ...shared(node.id, 2),
          };
      exercises.push(verify);
      seg('verify', 2, { exercise_ids: [verify.id] });
      reviewItems.push({ id: id('r'), node_id: node.id, source: 'variant_template', prompt_md: null, rubric: [] });
    } else {
      if (node.kind === 'concept') seg('struggle', 1, { for_segment_id: predict.id, hints: HINTS });
      const other = p.primary_format === 'visual' ? 'text' : 'visual';
      seg('resolve', 3, {
        ...explanation(p.primary_format),
        memory_hook_md: node.kind === 'fact' ? 'Picture it written on a bright yellow note stuck to your door.' : null,
        alt_explanations: [
          explanation(other),
          ...(interactive && node.kind === 'concept' ? [{
            format: 'interactive',
            content_md: 'Try breaking a percentage into parts. Reveal each step when you are ready, or carry on whenever you like.',
            tts_script: null,
            assets: [],
            widget: {
              kind: 'widget',
              widget: 'worked_example_stepper',
              params: structuredClone(WIDGET_FIXTURES.worked_example_stepper.params),
              text_alternative: WIDGET_FIXTURES.worked_example_stepper.text_alternative,
            },
          }] : []),
        ],
        sources: [],
      });
      // The widget samples: each is a segment of its own, with its two recall questions.
      for (const name of interactive ? (WIDGETS_FOR[node.kind] ?? []) : []) {
        const fixture = WIDGET_FIXTURES[name];
        const recalls = WIDGET_RECALL[name].map(([prompt_md, model_answer_md]) => ({ id: id('e'), type: 'free_recall', prompt_md, answer: { model_answer_md }, rubric, hints: [], ...shared(node.id, 1) }));
        exercises.push(...recalls);
        seg('resolve', 2, {
          format: 'interactive',
          content_md: 'Demo mode: something to try for yourself. A question comes first, then the activity, then two short checks from memory.',
          tts_script: null,
          assets: [],
          memory_hook_md: null,
          widget: {
            ...fixture,
            // The minimap always points at the concept its segment teaches.
            params: name === 'concept_minimap' ? { ...fixture.params, focus: node.id } : fixture.params,
            retrieval_prompts: recalls.map((r) => r.id),
          },
          alt_explanations: [],
          sources: [],
        });
      }
      if (node.kind === 'concept') {
        seg('self_explain', 1.5, { prompt_md: 'In one or two sentences, why must this be true?', model_answer_md: 'Because the idea follows from what came before it.' });
        seg('connect', 1, { content_md: 'This links to the idea you met just before.', analogy: null });
      }
      const practice =
        node.kind === 'fact'
          ? { id: id('e'), type: 'short_answer', prompt_md: 'What does the P in PACE stand for? Type one word.', answer: { canonical: 'Personalized' }, rubric: [], hints: HINTS, ...shared(node.id, 1), accept: ['personalised'] }
          : {
              id: id('e'),
              type: 'mcq',
              prompt_md: 'Which statement is right?',
              options: [
                { id: 'a', text_md: 'The first statement' },
                { id: 'b', text_md: 'The second statement' },
                { id: 'c', text_md: 'The third statement' },
              ],
              answer: { option_ids: ['a'] },
              rubric: [],
              hints: HINTS,
              ...shared(node.id, 1),
              distractor_feedback: [{ option_id: 'b', feedback_md: 'That mixes up cause and effect.', misconception_tag: 'cause_effect_swap' }],
            };
      exercises.push(practice);
      // A coding skill adds one more practice item: SQL on a term, an HTML page on an idea.
      const extra = coding ? [{ ...shared(node.id, 4), ...structuredClone(node.kind === 'fact' ? SQL_BOOKS : HTML_GARDEN), id: id('e'), rubric: [], hints: HINTS }] : [];
      // A drawing skill adds its picture exercises: to practice with, and to be checked on from memory.
      const media = pictures ? demoMediaExercises(node.kind === 'fact' ? 'fact' : 'concept', node.id, () => id('e')) : { practice: [], verify: [] };
      extra.push(...(media.practice as any[]));
      // A handwriting skill adds a character to trace, the same one on an empty square, and a check from memory.
      const strokes = handwriting ? demoStrokeExercises(node.id, () => id('e')) : { practice: [], verify: [] };
      extra.push(...(strokes.practice as any[]));
      exercises.push(...extra);
      seg('practice', 2, { exercise_ids: [practice.id, ...extra.map((x) => x.id)], ladder: null });
      const recall = `From memory: ${node.probe ?? 'explain the idea'}`;
      const verify = { id: id('e'), type: 'free_recall', prompt_md: recall, answer: { model_answer_md: 'A complete answer states the idea and why it holds.' }, rubric, hints: [], ...shared(node.id, 2) };
      exercises.push(verify, ...media.verify, ...strokes.verify);
      seg('verify', 2, { exercise_ids: [verify.id, ...media.verify.map((x: any) => x.id), ...strokes.verify.map((x: any) => x.id)] });
      const reviewId = id('r');
      reviewItems.push({ id: reviewId, node_id: node.id, source: 'prompt', prompt_md: recall, rubric });
      // A drawing skill reviews in the form it checked in: an idea's drawing, or a term's upload, comes back two reviews in every three.
      // A handwriting skill does the same with its character: written from memory again, two reviews in every three.
      const again: any = media.verify.at(-1) ?? strokes.verify.at(-1);
      if (again) reviewItems.push({ id: `${reviewId}x`, node_id: node.id, source: 'exercise', exercise_id: again.id, prompt_md: null, rubric: [] });
    }
    seg('close', 0.5, { content_md: 'Next: what does this make possible?' });
  }

  return {
    lesson_id: input?.lesson?.id ?? 'les1',
    title: `Sample lesson: ${(input?.nodes ?? []).map((n: any) => n.title).join('; ')}`.slice(0, 180),
    segments,
    exercises,
    review_items: reviewItems,
    variant_templates: variantTemplates,
    search_suggestions: [],
    safety_notes: [],
    uncertain_items: [],
    warnings: input?.verifier_feedback ? ['Rewritten after the independent review.'] : [],
  };
}

/** The demo verifier solves the demo lesson's own items correctly, then passes it. */
export function demoVerify(input: any): unknown {
  const base = { issues: [], patches: [], regenerate_reason: null, warnings: [] };
  if (input?.mode === 'solve') {
    const answer = (item: any): string => {
      const music = demoMusicSolution(item);
      if (music !== null) return music;
      // An erroneous example: the wrong step is found from the steps themselves, never from the key.
      const spot = demoErroneousSolution(item);
      if (spot !== null) return spot;
      if (item.type === 'mcq') return 'a';
      // A placement question answered by doing: the words to say, or the place to mark, worked out from the question alone.
      const doing = demoDoingSolution(item);
      if (doing !== null) return doing;
      if (item.type === 'short_answer') return /type the word \*\*ready\*\*/.test(item.prompt_md ?? '') ? 'ready' : 'Personalized';
      if (item.type === 'worked_problem') {
        // The demo problems are "what is p% of n" (or, for the second sample method, "what percentage of n is a"), so the demo solver works them out.
        const share = demoShareAnswer(item.prompt_md ?? '');
        if (share !== null) return share;
        const m = /(\d+(?:\.\d+)?)% of (\d+(?:\.\d+)?)/.exec(item.prompt_md ?? '');
        return m ? String((Number(m[1]) * Number(m[2])) / 100) : '30';
      }
      return 'Demo answer: the idea, and why it holds.';
    };
    return {
      ...base,
      mode: 'solve',
      verdict: null,
      resolutions: (input.solve_items ?? []).map((item: any) => ({ item_id: item.item_id, my_answer_md: answer(item), confidence: 'high' })),
      checked_summary: 'Demo mode: solved every item.',
    };
  }
  return { ...base, mode: 'review', verdict: 'pass', resolutions: [], checked_summary: 'Demo mode: the sample lesson passes as it stands.' };
}

/**
 * The demo grader. Six or more words is a full answer, two to five a partial one, and a single word
 * (or a final number the app's own check found wrong) a miss. It never reads for meaning.
 */
export function demoGrade(input: any): unknown {
  return {
    results: (input?.items ?? []).map((it: any) => {
      const rubric: { id: string; points: number; core: boolean }[] = it.item?.rubric ?? [];
      const words = String(it.production ?? '').trim().split(/\s+/).filter(Boolean).length;
      const wrongNumber = it.tool_results?.[0]?.equal === false;
      const level = wrongNumber || words < 2 ? 'lapsed' : words >= 6 ? 'recalled' : 'partial';
      const met = (c: { core: boolean }) => level === 'recalled' || (level === 'partial' && c.core);
      return {
        sid: it.sid,
        grade: level,
        criteria: rubric.map((c) => ({ criterion_id: c.id, status: met(c) ? 'met' : 'missed', points_awarded: met(c) ? c.points : 0, note: met(c) ? 'Present.' : 'Missing.' })),
        error_class: it.item?.node_kind === 'procedure' && level !== 'recalled' ? 'conceptual' : null,
        misconceptions: [],
        rubric_notes: level === 'recalled' ? 'Every criterion met.' : 'Not every criterion met.',
        probe_gap: [],
        feedback_line: level === 'recalled' ? 'Demo mode: that covers every point.' : level === 'partial' ? 'Demo mode: add the reason it holds.' : 'Demo mode: state the central idea.',
        ungradable_reason: null,
        measurement_caveat: null,
        unverified_by_execution: false,
        appeal_outcome: null,
        agrees_with_tutor: null,
      };
    }),
    warnings: [],
  };
}

const PLACEMENT_SHARED = { node_id: null, difficulty: 3, assets: [], accept: [], hints: [], explanation_md: 'Demo mode: explanations appear once the placement ends.', distractor_feedback: [], misconception_tags: [], solicit_explanation: false, sources: [], est_minutes: 1 };

/** The sound forms the sample sound course asks its "Methods" strand in, level by level, first choice first. */
const DEMO_SOUND_ORDER: Record<string, string[]> = {
  L1: ['sing_pitch', 'speak_phrase', 'rhythm_tap'],
  L2: ['speak_phrase', 'sing_pitch', 'rhythm_tap'],
  L3: ['rhythm_tap', 'speak_phrase', 'sing_pitch'],
};

/**
 * The same cell asked by doing it, where the sample course has a strand about doing: the sound
 * course's "Methods" strand is sung, said or clapped, and the picture course's "Key ideas" strand
 * is a picture to mark. Only a form the placement was offered is used; otherwise the cell is typed.
 */
function demoPlacementDoing(input: any, t: any, id: string, standInId: string): Record<string, unknown> | null {
  const offered: string[] = input?.doing_catalog?.types ?? [];
  const title = input?.skill?.title;
  if (showsAudio(title) && t.strand === 'methods') {
    const type = (DEMO_SOUND_ORDER[t.level_id] ?? DEMO_SOUND_ORDER.L1!).find((x) => offered.includes(x));
    const sound = { ...PLACEMENT_SHARED, id, alternative_id: standInId, rubric: [] };
    if (type === 'sing_pitch') {
      return { ...sound, type, prompt_md: 'Demo mode: play the note, then sing or hum it back and hold it for a second or two. Any octave that suits your voice is fine.', reference: true, answer: { notes: ['A3'], tolerance_cents: 50, any_octave: true } };
    }
    if (type === 'speak_phrase') {
      return { ...sound, type, prompt_md: 'Demo mode: say aloud the two-word English greeting people use before noon.', answer: { phrase: 'Good morning', language: 'en-US', shown: false } };
    }
    if (type === 'rhythm_tap') {
      return { ...sound, type, prompt_md: 'Demo mode: tap this rhythm with the count: quarter, quarter, two eighths, quarter.', answer: { pattern: ['q', 'q', 'e', 'e', 'q'], tempo: 90, tolerance_ms: 90, count_in_beats: 4 } };
    }
  }
  if (showsPictures(title) && t.strand === 'ideas' && offered.includes('draw_canvas')) {
    return { ...structuredClone(MARK_EXAMPLE), ...PLACEMENT_SHARED, id, prompt_md: 'Demo mode: mark the lowest point of the curve. Tap it, or draw a small ring around it.', rubric: [], alternative: null };
  }
  // The handwriting course's "Terms" strand is a character to write from memory.
  return demoStrokePlacement(input, t, id, PLACEMENT_SHARED);
}

/** What the demo solver answers for a placement question asked by doing. It reads the question and the picture, never a key. */
function demoDoingSolution(item: any): string | null {
  const prompt = String(item?.prompt_md ?? '');
  if (/greeting people use before noon/.test(prompt)) return 'Good morning';
  // A picture to mark arrives with its SVG source. The sample picture is one curve: its turning point is the place.
  const curve = /~~~svg[\s\S]*?<path d="M(\d+) (\d+) Q(\d+) (\d+) (\d+) (\d+)"/.exec(prompt);
  if (!curve) return null;
  const [x0, y0, cx, cy, x1, y1] = curve.slice(1).map(Number) as [number, number, number, number, number, number];
  return `${0.25 * x0 + 0.5 * cx + 0.25 * x1}, ${0.25 * y0 + 0.5 * cy + 0.25 * y1}`;
}

/**
 * Demo placement questions: one per target. Every other one is typed ("ready" is the right answer),
 * and the rest are answered in the learner's own words, so both ways of grading are exercised.
 * A cell of a strand about doing also gets the same thing asked by sound or on a picture.
 */
export function demoPlacementItems(input: any): unknown {
  const shared = PLACEMENT_SHARED;
  return {
    items: (input?.targets ?? []).map((t: any, i: number) => {
      // A question on one mapped concept (a quick check at the start of a unit). A method or a term is typed, so
      // "ready" is the right answer; an idea is answered in the learner's own words. Never asked by doing.
      // A question on something a level takes for granted from an earlier one (also in a unit's quick check). It is
      // typed, so "ready" is the right answer, and it names no concept.
      if (t.kind === 'assumed') {
        return {
          id: `p${i + 1}`,
          target_id: t.target_id,
          allow_idk: true,
          est_seconds: 45,
          exercise: { ...shared, id: `p${i + 1}e`, type: 'short_answer', prompt_md: `Demo mode, from an earlier level: ${t.statement} If you can already do this, type the word **ready**.`, answer: { canonical: 'ready' }, rubric: [] },
        };
      }
      if (t.kind === 'node') {
        const typed = t.node_kind !== 'concept';
        return {
          id: `p${i + 1}`,
          target_id: t.target_id,
          allow_idk: true,
          est_seconds: 45,
          exercise: typed
            ? { ...shared, node_id: t.target_id, id: `p${i + 1}e`, type: 'short_answer', prompt_md: `Demo mode: if you already know "${t.title}", type the word **ready**.`, answer: { canonical: 'ready' }, rubric: [] }
            : {
                ...shared,
                node_id: t.target_id,
                id: `p${i + 1}e`,
                type: 'free_recall',
                prompt_md: `Demo mode: in a sentence or two, say what you already know about "${t.title}".`,
                answer: { model_answer_md: 'A complete answer states the idea and why it holds.' },
                rubric: [
                  { id: 'c1', criterion: 'States the central idea correctly', points: 2, core: true },
                  { id: 'c2', criterion: 'Gives the reason it holds', points: 1, core: false },
                ],
              },
        };
      }
      const doing = demoPlacementDoing(input, t, `p${i + 1}d`, `p${i + 1}e`);
      return {
        id: `p${i + 1}`,
        target_id: t.target_id,
        allow_idk: true,
        est_seconds: 45,
        exercise:
          i % 2 === 0
            ? { ...shared, id: `p${i + 1}e`, type: 'short_answer', prompt_md: `Demo mode: if you already know "${t.title}", type the word **ready**.`, answer: { canonical: 'ready' }, rubric: [] }
            : {
                ...shared,
                id: `p${i + 1}e`,
                type: 'free_recall',
                prompt_md: `Demo mode: in a sentence or two, say what you already know about "${t.title}".`,
                answer: { model_answer_md: 'A complete answer states the idea and why it holds.' },
                rubric: [
                  { id: 'c1', criterion: 'States the central idea correctly', points: 2, core: true },
                  { id: 'c2', criterion: 'Gives the reason it holds', points: 1, core: false },
                ],
              },
        ...(doing ? { doing } : {}),
      };
    }),
    uncertain_items: [],
    warnings: [],
  };
}

/** The demo write-up repeats what code decided, and cites only what it was given. */
export function demoPlacementSummary(input: any): unknown {
  const targets: any[] = input?.targets ?? [];
  const receipts: any[] = input?.receipts ?? [];
  const shown = receipts.filter((r) => r.grade === 'recalled');
  return {
    learner_message_md: `Demo mode: you start at **${input?.recommended_start?.level_id ?? 'the first level'}**. This is a starting point, not a judgment.`,
    strand_notes: (input?.strands ?? []).map((s: any) => ({
      strand: s.strand,
      note: s.status === 'not_tested' || s.status === 'not_enough_evidence' ? 'Not enough evidence yet; your first lessons will tell us.' : `Demo mode: ${s.status} at ${s.level_id}.`,
    })),
    strengths: shown.slice(0, 1).map((r) => ({ text: 'Demo mode: answered this one fully.', evidence: [r.id] })),
    gaps: targets
      .filter((t) => (t.outcome === 'not_shown' || t.outcome === 'idk') && t.receipt_ids.length > 0)
      .slice(0, 3)
      .map((t) => ({ target_id: t.target_id, strand: t.strand, severity: 'medium', evidence: t.receipt_ids })),
    misconceptions: [],
    consolidation_topics: [],
    self_assessment_note: input?.self_assessment?.calibration_direction === 'insufficient' ? null : 'Demo mode: your own ratings were compared with what you showed.',
    warnings: [],
  };
}

/**
 * The demo tutor. It never reads for meaning: it follows the step's assistance state and the
 * button that was pressed, the way the real tutor's rules say it should.
 */
export function demoTutorReply(message: string): string {
  const result = /<tool_result name="([a-z_]+)">(.*?)<\/tool_result>/s.exec(message);
  // The learner said how sure they are. Nothing here says how the answer did: that comes from working it through.
  if (result?.[1] === 'confidence_pick') return 'Demo tutor: thanks, that is noted. Now walk me through how you got there, and we will check each step.';
  if (result) return `The check came back as ${result[2]}. So that is the answer.`;
  let input: any = null;
  try {
    input = JSON.parse(message);
  } catch {
    /* a plain message */
  }
  const said: string = input?.learner_message ?? message;
  const state = input?.exercise_state ?? null;
  const protectedNow = (state?.assistance ?? 'open') === 'after_grading';
  if (protectedNow) return 'Demo tutor: this one is yours to try first. "I don\'t know" is a fine answer, and help comes right after you answer.';
  const tool = (name: string, args: unknown): string => `<tool name="${name}">${JSON.stringify(args)}</tool>\n`;
  // A snippet to run is looked for before a sum: code often holds one.
  const snippet = /```(python|javascript|typescript)\s*\n([\s\S]*?)```/.exec(said);
  if (snippet) return `Let me run that instead of reading it.\n${tool('run_check', { kind: 'code', language: snippet[1], code: snippet[2] })}`;
  const sum = /(\d+)\s*[*x×]\s*(\d+)/.exec(said);
  if (sum) return `Let me check that instead of guessing.\n<tool name="run_check">{"kind":"math","expression":"${sum[1]}*${sum[2]}"}</tool>\n`;
  // Each of the tutor's other tools has a phrase that asks the demo tutor for it, so all of them can be tried in Demo mode.
  const interval = /interval (?:from|between) ([A-G][#b]?\d?) (?:to|and) ([A-G][#b]?\d?)/i.exec(said);
  if (interval) return `Let me work that out instead of guessing.\n${tool('run_check', { kind: 'music_theory', call: `interval_between("${interval[1]}", "${interval[2]}")` })}`;
  if (/^\s*(?:my answer is|i think (?:it's|it is|the answer is))\b/i.test(said)) return `Before I say anything about that, one question.\n${tool('confidence_pick', {})}`;
  if (/\b(?:note that|keep in mind that)\b/i.test(said)) return `Demo tutor: I will keep that in mind.\n${tool('save_note', { note: `The learner said: ${said.replace(/\s+/g, ' ').trim().slice(0, 180)}` })}`;
  if (/\bshow me (?:a |the )?(?:widget|comparison)\b/i.test(said)) {
    const w = WIDGET_FIXTURES.contrast_toggle;
    return `Demo tutor: here is the same idea as something you can flip between.\n${tool('show_widget', {
      widget: w.widget,
      params: w.params,
      prediction_gate: w.prediction_gate,
      explain_prompt: w.explain_prompt,
      retrieval_prompts: ['Without looking: which row stayed the same when you flipped the switch?', 'Without looking: what does recalling tell you that reading again does not?'],
      text_alternative: w.text_alternative,
    })}`;
  }
  if (/\bplay (?:me )?(?:a|an|the|that|it)\b/i.test(said)) {
    const notation = { clef: 'treble', key: 'C', meter: '4/4', tempo: 96, events: [{ notes: ['C4'], duration: 'q' }, { notes: ['E4'], duration: 'q' }, { notes: ['G4'], duration: 'q' }, { notes: ['C4', 'E4', 'G4'], duration: 'q' }] };
    return `Demo tutor: listen to the three notes one at a time, then together.\n${tool('play_notation', { notation, caption: 'C, E and G one at a time, then together as a C major chord.' })}`;
  }
  if (/\b(?:say (?:it|that|this) (?:aloud|out loud)|how (?:do you|do i) (?:say|pronounce) (?:it|that|this)|read (?:it|that|this) (?:aloud|out loud))\b/i.test(said)) {
    const title: string = input?.lesson?.node?.title ?? 'Spaced practice';
    return `Demo tutor: here it is to listen to. A voice built into your device says it, so treat it as a guide.\n${tool('speak', { text: title, language_code: 'en-US', rate: 0.9 })}`;
  }
  if (/\b(?:something to (?:try|run)|let me try (?:it|some code)|a sandbox)\b/i.test(said)) {
    return `Demo tutor: here is something to run and change for yourself. Tell me what you find.\n${tool('open_sandbox', {
      language: 'python',
      code: 'total = 0\nfor n in range(1, 6):\n    total += n\nprint(total)\n',
      instructions_md: 'Run it. Then change `6` to another number, and say what you expect it to print **before** you run it again.',
    })}`;
  }
  if (/\b(?:help me remember|i want to remember|add (?:this|that|it) to my reviews)\b/i.test(said)) {
    const title: string = input?.lesson?.node?.title ?? 'this idea';
    return `Demo tutor: I will ask you this again in your reviews.\n${tool('add_review_item', {
      prompt_md: `From memory: what is the idea behind "${title}", and when does it apply?`,
      rubric: [
        { id: 'c1', criterion: 'States the idea in their own words', points: 2, core: true },
        { id: 'c2', criterion: 'Says when it applies', points: 1, core: false },
      ],
    })}`;
  }
  switch (input?.button) {
    case 'just_tell_me':
      return state?.answer_key_md
        ? `Demo tutor: here it is. ${state.answer_key_md}\n<tool name="mark_told">{}</tool>\nThings you're told fade faster, so this will come back for review a bit sooner.`
        : 'Demo tutor: there is nothing to tell on this step. Read on, and ask me when a question comes up.';
    case 'explain_differently':
      return 'Demo tutor: here is the same idea another way, as a picture in words instead of a rule.\n<tool name="log_observation">{"observation":"explain_differently","detail":"Switched from the rule to a picture in words."}</tool>\n';
    case 'confused':
      return 'Demo tutor: which part is unclear: the words in the question, the first step, or why the step works?\n<tool name="log_observation">{"observation":"confused","detail":""}</tool>\n';
    case 'too_easy':
      return 'Demo tutor: then try this stretch: where would the same idea stop working?\n<tool name="log_observation">{"observation":"too_easy","detail":""}</tool>\n';
    case 'example':
      return 'Demo tutor: one example from everyday life, tied to your goal.';
    default:
      return 'Demo tutor: tell me what you have tried so far, and we will take the next step together.';
  }
}

/**
 * A stand-in for the replanner (`course.replan`). It reads the same input the real one gets:
 * a request to skip or go faster gets a skip with two proof questions, a concept that keeps being
 * missed gets a short extra lesson, a request to slow down gets one lesson fewer a week, and
 * otherwise nothing changes.
 */
export function demoReplan(input: any): unknown {
  const eligible: string[] = input?.eligible_node_ids ?? [];
  const request = String(input?.learner_request ?? '').toLowerCase();
  const all: any[] = (input?.course?.levels ?? []).flatMap((l: any) => l.units.flatMap((u: any) => u.nodes.map((n: any) => ({ ...n, level_id: l.id, unit_id: u.id }))));
  const first = all.find((n) => n.id === eligible[0]);
  const struggling = (input?.recent_performance ?? []).find((p: any) => p.lapses_in_last_4_reviews >= 2 && !eligible.includes(p.node_id));
  const nothing = (reason: string) => ({ actions: [], no_change_reasons: [reason], learner_message_md: '', warnings: [] });
  const proof = (id: string, node: any, prompt: string) => ({
    id,
    node_id: node.id,
    type: 'free_recall',
    difficulty: 5,
    prompt_md: prompt,
    assets: [],
    answer: { model_answer_md: 'A complete answer states the idea and why it holds.' },
    accept: [],
    rubric: [
      { id: 'c1', criterion: 'States the central idea correctly', points: 2, core: true },
      { id: 'c2', criterion: 'Gives the reason it holds', points: 1, core: false },
    ],
    hints: [],
    explanation_md: 'Demo mode: with the real AI engine, a full explanation appears here.',
    distractor_feedback: [],
    misconception_tags: [],
    solicit_explanation: false,
    sources: [],
    est_minutes: 2,
  });
  if (first && /skip|already know|faster/.test(request)) {
    return {
      actions: [
        {
          action: 'skip_with_proof',
          node_ids: [first.id],
          proof_items: [proof('p1', first, `From memory: what is the idea behind "${first.title}"?`), proof('p2', first, `Why does "${first.title}" hold?`)],
          reason: 'You asked to move faster, and this topic follows directly from what you have done.',
          evidence: ['learner_request: asked to skip ahead'],
        },
      ],
      no_change_reasons: [],
      learner_message_md: `If you can answer two quick questions on "${first.title}", you can skip it.`,
      warnings: [],
    };
  }
  if (first && struggling) {
    return {
      actions: [
        {
          action: 'insert_remediation',
          before_node_id: first.id,
          new_nodes: [
            {
              id: 'rn1',
              title: 'Sample idea, taken apart again',
              kind: 'concept',
              claim: 'Sample claim: the idea that kept slipping, set against the wrong idea it is mistaken for.',
              probe: 'In your own words, what is the difference between the idea and the mistake?',
              rubric: [
                { id: 'c1', criterion: 'States the central idea correctly', core: true },
                { id: 'c2', criterion: 'Says why the mistaken idea fails', core: false },
              ],
              transfer_probe: null,
              edges: { requires: [struggling.node_id], contrasts_with: [], analogous_to: [] },
              threshold: false,
              strand: first.strand,
              level_id: first.level_id,
              unit_id: first.unit_id,
              est_minutes: 10,
              exercise_types: ['free_recall'],
              tools_required: [],
              misconceptions_addressed: ['sample_mix_up'],
              mastery_policy: 'default_concept',
              viz: null,
              contrast: null,
              practice: null,
            },
          ],
          misconception_tags: ['sample_mix_up'],
          reason: 'The same idea has been missed more than once in review.',
          evidence: [`${struggling.node_id}: ${struggling.lapses_in_last_4_reviews} misses in the last 4 reviews`],
        },
      ],
      no_change_reasons: [],
      learner_message_md: 'One idea keeps slipping, so a short extra lesson on it comes next.',
      warnings: [],
    };
  }
  if (/slower|fewer|less/.test(request)) {
    const planned = Number(input?.pacing?.planned_lessons_per_week ?? 5);
    return {
      actions: [{ action: 'adjust_pacing', lessons_per_week: Math.max(1, planned - 1), reason: 'You asked for a lighter week.', evidence: [`pacing: ${planned} lessons a week planned`] }],
      no_change_reasons: [],
      learner_message_md: 'One lesson fewer a week, as you asked.',
      warnings: [],
    };
  }
  return nothing(request ? 'Demo mode: the sample replanner understands "skip", "faster" and "slower".' : 'Things are going to plan, so nothing needs to change.');
}

/**
 * A stand-in for `profile.explain`. It says what code told it and nothing more: the suggestion in the
 * page's own words, the fact line as written, and that the change can be undone.
 */
const DEMO_EXPLAIN_HEADLINES: Record<string, string> = {
  sequencing: 'Which comes first: the example or the rule',
  feedback_condition: 'What happens after a miss',
  primary_format: 'What an explanation leads with',
  session_minutes: 'How long a session is planned for',
  review_timing: 'When your reviews come back',
};

/**
 * A stand-in for the reply to a "That’s not right" note (prompt 03, `request: "note_reply"`): the facts it is
 * given, in the app’s own sentences. It says nothing the facts do not, and it does not read the note. What was
 * measured, what a note changes and what would settle it are not a model’s to word: the app shows its own sentences.
 */
function demoNoteReply(input: any): unknown {
  return {
    reply: {
      read: `Demo mode, so no AI engine read your note on “${String(input?.trait?.title ?? 'this')}”.`,
      your_say: String(input?.facts?.can_change ?? ''),
    },
    warnings: [],
  };
}

export function demoExplain(input: any): unknown {
  if (input?.request === 'note_reply') return demoNoteReply(input);
  const proposals: any[] = input?.proposals ?? [];
  return {
    explanations: proposals.map((p) => ({
      proposal_id: p.proposal_id,
      headline: DEMO_EXPLAIN_HEADLINES[p.field] ?? 'A suggested change',
      what_changes_md: `Demo mode: ${p.to}. Until now: ${String(p.from).toLowerCase()}.`,
      why_md: `${p.verdict?.facts?.[0] ?? ''} It is an early look from your own results, not a certainty.`.trim(),
      why_am_i_seeing_this: 'Your own results pointed to this, so the app is asking before it changes anything.',
      undo_note: 'Saying no is fine, and you can undo it at any time from this page.',
    })),
    learner_note_md: '',
    warnings: [],
  };
}

/**
 * A stand-in for `profile.analyze`. It keeps everything the learner said, leaves the unmeasured
 * defaults alone, and writes a summary of the right length.
 */
export function demoProfile(input: any): unknown {
  const said = input?.intake ?? {};
  const favorites: string[] = said.stated_favorites ?? [];
  const chunk = Number(input?.defaults?.chunk_size_now ?? 4);
  // The longest session the learner's own answers allow, as code worked it out.
  const minutes = Number(input?.defaults?.session_minutes_cap ?? Math.max(5, Math.min(60, Number(said.daily_minutes ?? 25), Number(said.focus_minutes ?? 25))));
  const entry = (value: unknown, plain: string, refs: string[], needs: boolean) => ({ value, plain_language: plain, evidence_refs: refs, judgment_note: 'Demo mode.', confounds: [], needs_evidence: needs });
  // Changes the learner has applied are in effect, and the summary follows them.
  const worked = input?.defaults?.feedback_style === 'worked_solution';
  const ruleFirst = input?.defaults?.sequencing === 'rule_first';
  const primary: string[] = input?.defaults?.primary_formats ?? ['text', 'visual', 'interactive'];
  return {
    traits: {
      working_memory: entry({ recommended_chunk_size: chunk }, `Lessons will introduce about ${chunk} new ideas at a time, with a quick recall check before moving on.`, ['defaults.chunk_size_now'], true),
      format_mix: entry({ primary, keep_for_engagement: favorites }, 'Lessons lead with a mix of text, pictures and things to try. What you said you enjoy stays in the mix.', ['intake.format_items'], true),
      feedback_style: entry({ style: worked ? 'worked_solution' : 'hint_ladder', tone: said.tone ?? 'encouraging' }, worked ? 'After a miss you see the worked solution, in the tone you asked for.' : 'After a miss you get hints one step at a time, in the tone you asked for.', ['intake.tone'], true),
      session_shape: entry({ session_minutes: minutes, break_every_minutes: minutes }, `Sessions are planned at about ${minutes} minutes.`, ['intake.daily_minutes', 'intake.focus_minutes'], true),
      motivation: entry({ drivers: said.drivers ?? [], goal_orientation: said.goal_orientation ?? 'mixed', momentum_lines: said.momentum_lines ?? true }, 'Examples are chosen with what you are learning for in mind.', ['intake.goals', 'intake.drivers'], false),
      structure_preference: entry({ style: said.structure ?? 'balanced', big_picture_first: said.big_picture_first ?? true }, 'Lessons follow the amount of guidance you asked for.', ['intake.structure'], true),
    },
    playbook: {
      directives: [
        { text: `Introduce at most ${chunk} new ideas before a recall check.`, based_on: ['traits.working_memory'] },
        { text: ruleFirst ? 'Start each new idea with the rule, then a worked example.' : 'Start each new idea with a worked example before the rule.', based_on: ['defaults.sequencing'] },
        { text: worked ? 'After a wrong attempt, show the worked solution.' : 'After a wrong attempt, give hints one step at a time.', based_on: ['traits.feedback_style'] },
        { text: `Keep the tone ${said.tone ?? 'encouraging'}.`, based_on: ['intake.tone'] },
        { text: 'Lead with a mix of text, pictures and things to try.', based_on: ['traits.format_mix'] },
        { text: `Plan sessions of about ${minutes} minutes.`, based_on: ['intake.daily_minutes'] },
      ],
      accommodation_notes: (input?.accommodations ?? []).includes('extended_time') ? ['Offer extended time on any timed item.'] : [],
    },
    summary_for_learner_md:
      'Demo mode: this is a sample summary, written without an AI engine. ' +
      `Here is how the app will teach you to begin with. Lessons will bring in about ${chunk} new ideas at a time and stop for a quick check from memory before moving on. ` +
      (ruleFirst ? 'Each new idea starts with the rule, ' : 'Each new idea starts with an example, ') +
      (worked ? 'and when an answer misses you see the worked solution, as you chose after your own results. ' : 'and when an answer misses you get hints one step at a time rather than the whole solution at once. ') +
      `Sessions are planned at about ${minutes} minutes, in the tone you asked for. ` +
      'You told the app what you enjoy, and that stays in the mix; which formats actually help you most is something your lessons will show over time. ' +
      'Several things are still unknown on purpose: how much suits you at once, how quickly things fade for you, and whether examples or rules first works better. ' +
      'The app learns those from the short memory activities and from your lessons and reviews, and it will ask before it changes how it teaches you.',
    mismatch_messages: ((input?.mismatch_candidates ?? []) as { id: string; stated: string; observed: string }[]).map((c) => ({
      candidate_id: c.id,
      message_md: `Demo mode: ${c.stated} ${c.observed} Liking a way of learning and remembering from it are different things, and both matter.`,
      teaching_implication: 'What you enjoy stays in your lessons.',
    })),
    changes_from_previous: [],
    warnings: [],
  };
}

/**
 * The Demo project of several files, in one of the languages whose files the code runner runs
 * together: a program split between a file of functions and a file that uses them, or a page and
 * its style sheet. The brief names the files it starts with, the entry file first.
 */
function demoFilesProject(language: string, ids: string[]): Record<string, unknown> {
  const lines = (...items: string[]) => items.join(String.fromCharCode(10));
  if (language === 'html') {
    return {
      brief_md:
        'Demo mode: make a small web page in two files, for example a care card for one plant. The page itself goes in `index.html`: one main heading, a short paragraph and a list of at least three things to do. All of its styling goes in `styles.css`, which the page links with `<link rel="stylesheet" href="styles.css">`.',
      deliverable: {
        kind: 'code',
        description_md: 'The page in index.html and its styling in styles.css, written in the editor. You see the page drawn there as you write.',
        language: 'html',
        files: ['index.html', 'styles.css'],
        pictures_show_md: null,
        in_words_md: null,
      },
      requires_capability: 'code_runner',
      rubric: [
        { id: 'k1', criterion: 'The page holds what the brief asks', points: 4, core: true, description: 'Read as written, the page has one main heading, a paragraph and a list of at least three items.', node_ids: ids },
        { id: 'k2', criterion: 'The styling is in the style sheet', points: 2, core: false, description: 'The page links the style sheet, and the rules for color and spacing are in that file, not in the page.', node_ids: ids },
        { id: 'k3', criterion: 'The page can be read without help', points: 2, core: false, description: 'The heading says what the page is about, and each list item is short and clear.', node_ids: ids },
      ],
      self_check_md: lines('- Does the page link the style sheet?', '- Is every color and spacing rule in the style sheet?', '- Is there one main heading and a list?'),
    };
  }
  const end = language === 'typescript' ? 'ts' : language === 'javascript' ? 'js' : 'py';
  const how =
    language === 'python'
      ? '`main.py` brings them in with `from stats import lowest, highest, average`'
      : `\`main.${end}\` brings them in with \`import { lowest, highest, average } from "./stats${language === 'typescript' ? '' : '.js'}"\`, and \`stats.${end}\` gives them out with \`export\``;
  return {
    brief_md: `Demo mode: write one small program in two files. \`stats.${end}\` holds three functions that work out the lowest, the highest and the average of a list of numbers. ${how}, applies them to a list of numbers written at its top, and prints each result with a label.`,
    deliverable: {
      kind: 'code',
      description_md: `Two files, written in the editor: stats.${end} with the three functions, and main.${end}, which uses them and prints the results. A run starts in main.${end}; you can run it there as often as you like before you hand it in.`,
      language,
      files: [`main.${end}`, `stats.${end}`],
      pictures_show_md: null,
      in_words_md: null,
    },
    requires_capability: 'code_runner',
    rubric: [
      { id: 'k1', criterion: 'The program does what the brief asks', points: 4, core: true, description: 'Read file by file, each result it prints follows from the numbers written at the top of the file a run starts in.', node_ids: ids },
      { id: 'k2', criterion: 'The work is divided between the files', points: 2, core: false, description: 'The functions that work things out are in one file, and the other file brings them in and does the printing.', node_ids: ids },
      { id: 'k3', criterion: 'An awkward case is dealt with', points: 2, core: false, description: 'The program says what it does with an empty list, or with a single number.', node_ids: ids },
    ],
    self_check_md: lines('- Does one file bring in the functions of the other?', '- Does each printed line have a label?', '- What happens with an empty list?'),
  };
}

/**
 * A stand-in for the exam builder (`exam.build`). For a level exam it writes one question per idea
 * of the level, in a new wording each sitting: an explanation for an idea, a typed word for a
 * term, a fresh percentage for a method. For a capstone it works the course map's brief out in full,
 * handed in the way the level is taught where the builder was offered that (`capabilities.deliverable_kinds`):
 * as pictures for the picture course, as a program for the code course, and as something written otherwise.
 *
 * Where the exam may hold a sound-input or a picture question (`capabilities.performance`), the
 * first idea that is taught that way is asked that way: a sound question with a written stand-in,
 * or a drawing with its question in words. Every other idea is asked in writing, as before.
 */
export function demoExam(input: any): unknown {
  const levelId: string = input?.level?.id ?? 'L1';
  const nodes: any[] = input?.nodes ?? [];
  const n = Number(input?.sitting_no ?? 1);
  const base = { mode: input?.mode ?? 'level_exam', level_id: levelId, uncertain_items: [], warnings: input?.verifier_feedback ? ['Rewritten after the independent review.'] : [] };
  if (input?.mode === 'capstone') {
    const ids = nodes.map((x) => x.id);
    const kinds: string[] = input?.capabilities?.deliverable_kinds ?? ['text'];
    const project = (fields: Record<string, unknown>) => ({
      ...base,
      level_exam: null,
      capstone: {
        title: input?.capstone_spec?.title ?? 'A small sample project',
        milestones: [
          { id: 'm1', description_md: 'Decide what you will make and what it should show.', est_minutes: 5 },
          { id: 'm2', description_md: 'Make it, check it against the list, and hand it in.', est_minutes: 15 },
        ],
        safety_notes: [],
        est_minutes: 20,
        ...fields,
      },
    });
    // A level taught by drawing: the project is a drawing, handed in as pictures.
    if (kinds.includes('upload')) {
      return project({
        brief_md: 'Demo mode: draw one chart or diagram of your own that uses what this level taught, for example a bar chart of three things you counted today. Draw it on paper or in any drawing program.',
        deliverable: {
          kind: 'upload',
          description_md: 'Your finished chart or diagram, as one to four pictures: a photo or a screenshot.',
          pictures_show_md: 'The whole drawing in one picture, with every label readable. Add a closer picture if the labels are small.',
          in_words_md:
            'If you cannot draw or photograph it, describe your chart or diagram in words instead: what it shows, each part with its size or value and its label, and how the parts are arranged. Write it so exactly that someone else could draw it from your words.',
          language: null,
        },
        requires_capability: 'upload_critique',
        rubric: [
          { id: 'k1', criterion: 'The drawing shows the main ideas of the level correctly', points: 4, core: true, description: 'Each part of the drawing stands for the right thing, at the right size or in the right place.', node_ids: ids },
          { id: 'k2', criterion: 'Every part is labeled', points: 2, core: false, description: 'A label on or beside each part, readable in the picture.', node_ids: ids },
          { id: 'k3', criterion: 'The drawing can be read without help', points: 2, core: false, description: 'A title or a caption says what the drawing shows.', node_ids: ids },
        ],
        self_check_md: ['- Is every part labeled?', '- Can the labels be read in your picture?', '- Does a title say what it shows?'].join(String.fromCharCode(10)),
      });
    }
    // A level taught by SQL, in a skill that is about SQL: the project is a few queries about tables the lessons used.
    const offered = ((input?.deliverable_catalog ?? []) as any[]).find((e) => e.kind === 'code');
    const tables: any[] = offered?.tables ?? [];
    if (kinds.includes('code') && tables.length > 0 && (/\bsql\b/i.test(String(input?.skill?.title ?? '')) || !/\b(python|javascript|typescript|html)\b/.test(String(offered?.fields?.language ?? '').split('.')[0] ?? ''))) {
      return project({
        brief_md: 'Demo mode: answer two questions about the tables below with SQL of your own. First list every row of one table, in an order you choose and say. Then count the rows.',
        deliverable: {
          kind: 'code',
          description_md: 'Two SQL queries, written in the editor: one that lists the rows in a stated order, and one that counts them. You can run them there as often as you like before you hand them in.',
          language: 'sql',
          tables_id: tables[0].id,
          pictures_show_md: null,
          in_words_md: null,
        },
        requires_capability: 'code_runner',
        rubric: [
          { id: 'k1', criterion: 'The queries answer what the brief asks', points: 4, core: true, description: 'Read against the tables, the first query lists every row in the stated order and the second gives their number.', node_ids: ids },
          { id: 'k2', criterion: 'The queries can be followed', points: 2, core: false, description: 'Each query names the columns it wants, and a comment says what it is for.', node_ids: ids },
          { id: 'k3', criterion: 'The order is stated, not left to chance', points: 2, core: false, description: 'The listing has an ORDER BY that matches the order the learner says it is in.', node_ids: ids },
        ],
        self_check_md: ['- Does the listing have an ORDER BY?', '- Does the count give one number?', '- Does a comment say what each query is for?'].join(String.fromCharCode(10)),
      });
    }
    // A coding skill whose name says "several files": the project is a few files that are run together, in the language the
    // name gives (Python where it names none). Only where the builder was told that language can be several files.
    const several: string[] = offered?.several_files?.languages ?? [];
    const title = String(input?.skill?.title ?? '');
    if (kinds.includes('code') && several.length > 0 && /\bseveral files\b/i.test(title)) {
      const wanted = /\btypescript\b/i.test(title) ? 'typescript' : /\bjavascript\b/i.test(title) ? 'javascript' : /\b(html|css)\b/i.test(title) ? 'html' : 'python';
      return project(demoFilesProject(several.includes(wanted) ? wanted : several[0]!, ids));
    }
    // A level taught by writing code: the project is a program, written in the language the lessons used.
    if (kinds.includes('code')) {
      const language: string = offered?.example?.language ?? 'python';
      return project({
        brief_md:
          'Demo mode: write one small program that uses what this level taught, for example one that works out the lowest, the highest and the average of a list of numbers written at its top, and prints each with a label.',
        deliverable: { kind: 'code', description_md: 'One program, written in the editor. You can run it there as often as you like before you hand it in.', language, pictures_show_md: null, in_words_md: null },
        requires_capability: 'code_runner',
        rubric: [
          { id: 'k1', criterion: 'The program does what the brief asks', points: 4, core: true, description: 'Read line by line, each result it prints follows from the numbers written at its top.', node_ids: ids },
          { id: 'k2', criterion: 'The steps can be followed', points: 2, core: false, description: 'Names say what things hold, and each step does one thing.', node_ids: ids },
          { id: 'k3', criterion: 'An awkward case is dealt with', points: 2, core: false, description: 'The program says what it does with an empty list, or with a single number.', node_ids: ids },
        ],
        self_check_md: ['- Does each printed line have a label?', '- Do the names say what things hold?', '- What happens with an empty list?'].join(String.fromCharCode(10)),
      });
    }
    return {
      ...base,
      level_exam: null,
      capstone: {
        title: input?.capstone_spec?.title ?? 'A small sample project',
        brief_md: 'Demo mode: pick one real example from your own life where this level would help, and write up how you would use what you learned on it.',
        deliverable: { kind: 'text', description_md: 'A short write-up, in your own words: the example, what you did, and why it works.' },
        requires_capability: null,
        rubric: [
          { id: 'k1', criterion: 'Uses the main ideas of the level correctly on the example', points: 4, core: true, description: 'The ideas are applied, not just named.', node_ids: ids },
          { id: 'k2', criterion: 'Carries out a method without slips', points: 2, core: false, description: 'The working can be followed and is right.', node_ids: ids },
          { id: 'k3', criterion: 'Says why the approach fits the example', points: 2, core: false, description: 'A reason, not only a result.', node_ids: ids },
        ],
        milestones: [
          { id: 'm1', description_md: 'Choose your example and note what you want to find out.', est_minutes: 5 },
          { id: 'm2', description_md: 'Work it through and write it up.', est_minutes: 15 },
        ],
        self_check_md: ['- Is the example real?', '- Did you show your working?', '- Did you say why it works?'].join(String.fromCharCode(10)),
        safety_notes: [],
        est_minutes: 20,
      },
    };
  }
  const shared = (nodeId: string, minutes: number) => ({
    node_id: nodeId,
    difficulty: 6,
    assets: [],
    accept: [],
    hints: [],
    explanation_md: 'Demo mode: with the real AI engine, a full explanation appears here once the exam is graded.',
    distractor_feedback: [],
    misconception_tags: [],
    solicit_explanation: false,
    sources: [],
    est_minutes: minutes,
  });
  const rubric = [
    { id: 'c1', criterion: 'States the central idea correctly', points: 2, core: true },
    { id: 'c2', criterion: 'Gives the reason it holds', points: 1, core: false },
  ];
  const stepRubric = [
    { id: 'c1', criterion: 'method: builds the percentage from simpler ones', points: 2, core: true },
    { id: 'c2', criterion: 'execution: reaches the right number', points: 1, core: false },
  ];
  const percent = 10 + 5 * n;
  const music = showsMusic(input?.skill?.title);
  const itemFor = (node: any, i: number) => {
    const id = `x${i + 1}`;
    // The music course's exam asks about music. Exams take typed and written answers only, so these are typed.
    if (music && node.kind === 'procedure') {
      return { id, type: 'short_answer', prompt_md: `Demo exam ${n}: name the interval from C up to G. Type its two-word name.`, answer: { canonical: 'perfect fifth' }, rubric: [], ...shared(node.id, 1), accept: ['P5', 'perfect 5th', 'a perfect fifth'] };
    }
    if (music && node.kind === 'fact') {
      return { id, type: 'short_answer', prompt_md: `Demo exam ${n}: how many sharps are in the key signature of D major? Type the number.`, answer: { canonical: '2' }, rubric: [], ...shared(node.id, 1), accept: ['two', '2 sharps', 'two sharps'] };
    }
    if (node.kind === 'procedure') {
      // A level with two methods (the code course has one written as code and one worked on paper) gets two different sums:
      // an exam may not ask the same question twice. The first method's question is the one it always was.
      const p = percent + 5 * nodes.slice(0, i).filter((x) => x.kind === 'procedure').length;
      return { id, type: 'worked_problem', prompt_md: `Demo exam ${n}: a jacket is marked down. What is ${p}% of 200? Show each step.`, answer: { final_answer_md: String((p * 200) / 100), check_md: 'Divide by 200 and multiply by 100.' }, rubric: stepRubric, ...shared(node.id, 3) };
    }
    if (node.kind === 'fact') {
      return { id, type: 'short_answer', prompt_md: `Demo exam ${n}: PACE is short for "______ Adaptive Course Engine". Type the missing word.`, answer: { canonical: 'Personalized' }, rubric: [], ...shared(node.id, 1), accept: ['personalised'] };
    }
    return { id, type: 'free_recall', prompt_md: `Demo exam ${n}: a friend has never met "${node.title}". In two or three sentences, explain it to them and say why it holds.`, answer: { model_answer_md: 'A complete answer states the idea and why it holds.' }, rubric, ...shared(node.id, 3) };
  };
  // One performance question per exam: for the first idea, in course order, that the exam may ask by sound or by picture.
  const offered = ((input?.capabilities?.performance ?? []) as { type: string; requires_capability: string; node_ids: string[] }[]).filter((o) => Array.isArray(o.node_ids));
  const performer = nodes.find((node) => offered.some((o) => o.node_ids.includes(node.id)));
  const option = performer ? offered.find((o) => o.node_ids.includes(performer.id)) : undefined;
  const standIns: any[] = [];
  const performanceItem = (node: any, i: number): any | null => {
    if (!option || node.id !== performer.id) return null;
    const id = `x${i + 1}`;
    // A character to write from memory. It needs no stand-in: a learner who cannot draw chooses its strokes, which the app provides.
    if (option.type === 'handwriting_stroke') return { id, ...shared(node.id, 2), ...demoStrokeExamItem(node, n) };
    const sound = demoSoundExamItem(option.type, n);
    if (sound) {
      // The written question that can be answered in its place. It belongs to no component.
      standIns.push({ id: `${id}w`, type: 'free_recall', prompt_md: `Demo exam ${n}, in writing: a friend has never met "${node.title}". In two or three sentences, explain it to them and say why it holds.`, answer: { model_answer_md: 'A complete answer states the idea and why it holds.' }, rubric, ...shared(node.id, 3) });
      return { id, ...shared(node.id, 2), rubric: [], alternative_id: `${id}w`, ...sound };
    }
    if (option.type === 'draw_canvas') {
      const shape = ['a square', 'a rectangle that is twice as wide as it is tall', 'a triangle with two equal sides'][n % 3];
      return {
        id,
        type: 'draw_canvas',
        prompt_md: `Demo exam ${n}: draw ${shape}, and put a small mark in each of its corners.`,
        canvas: { height: 600, background_svg: null, background_alt: null },
        answer: { kind: 'sketch', model_answer_md: `A closed shape with straight sides that is ${shape}, with a small mark inside each corner.` },
        rubric: [
          { id: 'c1', criterion: 'A closed shape with straight sides, of the kind asked for', points: 2, core: true },
          { id: 'c2', criterion: 'Each corner has a small mark in it', points: 1, core: false },
        ],
        alternative: { prompt_md: `In words: describe ${shape}. How many corners does it have, and where would you put a mark in each?` },
        ...shared(node.id, 3),
      };
    }
    if (option.type === 'upload_critique') {
      const counts = [`apples ${n + 2}, pears ${n}, plums ${n + 4}`, `cats ${n + 3}, dogs ${n + 1}, birds ${n + 5}`][n % 2];
      return {
        id,
        type: 'upload_critique',
        prompt_md: `Demo exam ${n}: on paper, or in any drawing app, draw a bar chart of these three counts: ${counts}. Label each bar. Then take a photo or a screenshot of it and upload it.`,
        deliverable: 'A photo or screenshot of your bar chart',
        answer: { model_answer_md: 'Three labeled bars standing on one line, each as tall as its count.' },
        rubric: [
          { id: 'c1', criterion: 'Three bars, one for each count, with heights in the right order', points: 2, core: true },
          { id: 'c2', criterion: 'Each bar is labeled', points: 1, core: false },
        ],
        alternative: { prompt_md: 'In words: describe the bar chart you would draw. Which bar is tallest, which is shortest, and how do their heights compare?' },
        ...shared(node.id, 6),
      };
    }
    return null;
  };
  const asked = nodes.map((node, i) => performanceItem(node, i) ?? itemFor(node, i));
  const items = [...asked, ...standIns];
  const components = ((input?.exam_spec?.components ?? []) as any[]).map((c, ci) => {
    // Each question goes to the first component that tests its idea.
    const own = asked.filter((item) => (input.exam_spec.components as any[]).findIndex((x) => x.node_ids.includes(item.node_id)) === ci);
    return { id: c.id, strand: c.strand, item_ids: own.map((item) => item.id), requires_capability: option && own.some((item) => item.id === asked[nodes.indexOf(performer)]?.id && item.type === option.type) ? option.requires_capability : null };
  });
  return {
    ...base,
    capstone: null,
    level_exam: {
      learner_intro_md: 'Demo mode: a short check of this level. No hints this time, and nothing is marked until you hand it in.',
      components,
      items,
      coverage: ((input?.level?.can_do ?? []) as any[]).map((cd) => ({ can_do_id: cd.id, item_ids: asked.map((item) => item.id) })),
    },
  };
}
