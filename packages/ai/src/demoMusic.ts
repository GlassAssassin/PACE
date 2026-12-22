// Demo mode's music course. A skill whose name mentions "music" gets these concepts and lessons
// instead of the plain sample: notation that is drawn and can be played, music-theory questions
// whose keys the app works out with `tonal`, and ear training. Every other skill is unchanged.
//
// Each question's `key` below is what a lesson builder would state. The app never trusts it: the
// lesson's code checks recompute it from `call`, and a wrong one would refuse the lesson.
import { MUSIC_TEMPLATES } from '@pace/core';

export const showsMusic = (title: unknown): boolean => /music/i.test(String(title ?? ''));

type Kind = 'concept' | 'procedure' | 'fact';
interface Spec {
  clef: 'treble' | 'bass';
  key: string;
  meter: string | null;
  tempo: number;
  events: { notes: string[]; duration: string }[];
}

const row = (notes: string[][], duration: string, over: Partial<Spec> = {}): Spec => ({ clef: 'treble', key: 'C', meter: null, tempo: 80, events: notes.map((n) => ({ notes: n, duration })), ...over });
const notation = (spec: Spec) => ({ kind: 'notation', content: JSON.stringify(spec), alt_text: null, language: null });

const HINTS = [
  { rung: 'H1', text_md: 'Read the question again and say it in your own words.' },
  { rung: 'H2', text_md: 'Think back to how the idea was explained a moment ago.' },
  { rung: 'H3', text_md: 'Write the letter names out in a row and count along them.' },
  { rung: 'H4', text_md: 'Take the first step out loud, then finish it yourself.' },
];
const RUBRIC = [
  { id: 'c1', criterion: 'States the central idea correctly', points: 2, core: true },
  { id: 'c2', criterion: 'Gives the reason it holds', points: 1, core: false },
];

/** A music question as the demo writes it: what kind, what is asked, the call and the stated key. */
interface Question {
  type: 'music_theory' | 'notation_read' | 'ear_training';
  prompt_md: string;
  call: string;
  key: string;
  notation?: Spec;
  sound?: Spec;
  choices?: string[];
}

interface Topic {
  id: string;
  kind: Kind;
  title: string;
  strand: string;
  claim: string;
  probe: string;
  gap: string;
  predict: string;
  /** The explanation, with the notation it shows. Not used for a procedure, which starts with practice. */
  explain?: { text: string; shown: Spec; other: string; otherShown: Spec; hook: string | null };
  selfExplain?: [string, string];
  /** For a procedure: the worked example and which example template makes its fresh problems. */
  ladder?: { stem: string; steps: [string, string][]; final: string; template: keyof typeof MUSIC_TEMPLATES };
  practice: Question[];
  verify: Question[];
}

const THIRD_OR_FIFTH = ['minor third', 'major third', 'perfect fifth'];

export const MUSIC_TOPICS: Topic[] = [
  {
    id: 'intervals',
    kind: 'concept',
    title: 'Intervals: the distance between two notes',
    strand: 'ideas',
    claim: 'An interval names the distance between two notes with a number (how many letter names it spans) and a quality (its exact size in semitones).',
    probe: 'what the two parts of an interval\'s name tell you, with an example',
    gap: 'Two notes can sit close together or far apart. How do musicians say exactly how far?',
    predict: 'Before reading on: how would you describe the distance from C up to E? A guess is fine.',
    explain: {
      text: 'An **interval** is the distance between two notes. Its **number** counts the letter names from the lower note to the upper one, counting both: C to E spans C, D, E, so it is a third. Its **quality** says exactly how big that third is: C to E is four semitones, a **major third**. Play the example and listen to the two notes, one after the other.',
      shown: row([['C4'], ['E4']], 'h'),
      other: 'Look at the staff. The lower note sits on a line and the upper note on the second line above it: five letter names from C to G, so a fifth. Seven semitones make it a **perfect fifth**. Play it and compare it with the third.',
      otherShown: row([['C4'], ['G4']], 'h'),
      hook: null,
    },
    selfExplain: ['In one or two sentences: why are C to E and C to E flat both thirds, but not the same third?', 'Both span three letter names, C, D and E, so both are thirds. C to E is four semitones, a major third; C to E flat is three, a minor third.'],
    practice: [
      { type: 'notation_read', prompt_md: 'Name the interval between the two notes on the staff.', call: 'interval_between(e1, e2)', key: 'perfect fifth', notation: row([['D4'], ['A4']], 'h') },
      { type: 'ear_training', prompt_md: 'Listen to the two notes, the lower one first. Which interval do you hear?', call: 'interval_between(e1, e2)', key: 'major third', sound: row([['C4'], ['E4']], 'h'), choices: THIRD_OR_FIFTH },
    ],
    verify: [
      { type: 'music_theory', prompt_md: 'Which note is a major third above D?', call: "transpose('D', 'major third')", key: 'F#' },
      { type: 'ear_training', prompt_md: 'Listen to two more notes. Which interval is it this time?', call: 'interval_between(e1, e2)', key: 'perfect fifth', sound: row([['D4'], ['A4']], 'h'), choices: THIRD_OR_FIFTH },
    ],
  },
  {
    id: 'key_signatures',
    kind: 'fact',
    title: 'Key signatures: the sharps or flats of a key',
    strand: 'terms',
    claim: 'A key signature lists the sharps or flats a key uses throughout; each step up a fifth from C adds one sharp.',
    probe: 'what a key signature is and how the sharps add up from C major',
    gap: 'Why do some pieces start with a cluster of sharps at the left of every line?',
    predict: 'Before reading on: how many sharps do you think D major has? A guess is fine.',
    explain: {
      text: 'A **key signature** lists the sharps or flats a key uses all the way through, so they need not be written on every note. C major has none. Each step up a fifth adds one sharp: G major has one (F sharp), D major two, A major three. The scale below is G major: its one sharp is in the key signature, not on the note.',
      shown: { clef: 'treble', key: 'G', meter: '4/4', tempo: 100, events: ['G4', 'A4', 'B4', 'C5', 'D5', 'E5', 'F#5', 'G5'].map((n) => ({ notes: [n], duration: 'q' })) },
      other: '',
      otherShown: row([['G4']], 'w'),
      hook: 'The sharps arrive in this order: F, C, G, D, A, E, B. Picture them queueing up, F first.',
    },
    practice: [{ type: 'music_theory', prompt_md: 'How many sharps or flats are in the key signature of D major?', call: "key_signature('D', 'major')", key: '2 sharps' }],
    verify: [{ type: 'music_theory', prompt_md: 'How many sharps or flats are in the key signature of A major?', call: "key_signature('A', 'major')", key: '3 sharps' }],
  },
  {
    id: 'name_interval',
    kind: 'procedure',
    title: 'Name an interval from its two notes',
    strand: 'methods',
    claim: 'To name an interval, count the letter names for its number, then the semitones for its quality.',
    probe: 'the interval from F up to C, and say how you worked it out',
    gap: 'Given any two notes, how do you work out the name of the distance between them?',
    predict: 'Before any help: what would you call the distance from C up to G? Take a guess.',
    ladder: {
      stem: 'Name the interval from D up to A.',
      steps: [
        ['Count the letter names from D to A, counting both: D, E, F, G, A. That is five, so it is a fifth.', 'The number of an interval is how many letter names it spans.'],
        ['Count the semitones from D to A: seven. A fifth of seven semitones is a perfect fifth.', 'The quality of an interval comes from its exact size in semitones.'],
      ],
      final: 'perfect fifth',
      template: 'name_interval',
    },
    practice: [{ type: 'notation_read', prompt_md: 'Name the interval between these two notes.', call: 'interval_between(e1, e2)', key: 'minor third', notation: row([['E4'], ['G4']], 'h') }],
    verify: [{ type: 'music_theory', prompt_md: 'Name the interval from E up to B.', call: "interval_between('E', 'B')", key: 'perfect fifth' }],
  },
  {
    id: 'hear_interval',
    kind: 'procedure',
    title: 'Recognize an interval by ear',
    strand: 'methods',
    claim: 'To recognize an interval by ear, sing up the scale from the lower note to the upper one and count the steps, then listen for its character.',
    probe: 'how you would tell a major third from a perfect fifth by ear',
    gap: 'You hear two notes. With no page in front of you, how can you tell how far apart they are?',
    predict: 'Before any help: think of the first two notes of a tune you know well. Are they close together or far apart?',
    ladder: {
      stem: 'Two notes are played: C, then the G above it. Which interval is it?',
      steps: [
        ['Sing the lower note, then sing up the scale to the upper one, counting as you go: C is 1, D is 2, E is 3, F is 4, G is 5.', 'Each step of the scale is one letter name, so the count gives the number.'],
        ['Five steps is a fifth. It sounds open and steady, which is how a perfect fifth sounds.', 'Each interval has its own character, which the ear learns to match to its name.'],
      ],
      final: 'perfect fifth',
      template: 'hear_interval',
    },
    practice: [
      { type: 'ear_training', prompt_md: 'Listen to the two notes. Which interval do you hear: a third or a fifth, and which kind?', call: 'interval_between(e1, e2)', key: 'major third', sound: row([['F4'], ['A4']], 'h'), choices: THIRD_OR_FIFTH },
      {
        type: 'ear_training',
        prompt_md: 'Listen to the four notes. The first one is degree 1 of C major. Which scale degrees do you hear, in order?',
        call: "scale_degrees('C', 'major', notes)",
        key: '1 2 3 1',
        sound: row([['C4'], ['D4'], ['E4'], ['C4']], 'q', { meter: '4/4', tempo: 90 }),
      },
      {
        type: 'ear_training',
        prompt_md: 'Listen to the rhythm, tapped on one note. Which of these did you hear?',
        call: 'rhythm_of(rhythm)',
        key: 'q q e e q',
        sound: { clef: 'treble', key: 'C', meter: '4/4', tempo: 90, events: ['q', 'q', 'e', 'e', 'q'].map((d) => ({ notes: ['B4'], duration: d })) },
        choices: ['q q e e q', 'q e e q q', 'e e q q q'],
      },
    ],
    verify: [{ type: 'ear_training', prompt_md: 'Listen to the two notes. Which interval is it?', call: 'interval_between(e1, e2)', key: 'perfect fifth', sound: row([['E4'], ['B4']], 'h'), choices: THIRD_OR_FIFTH }],
  },
  {
    id: 'triads',
    kind: 'concept',
    title: 'Major and minor triads',
    strand: 'ideas',
    claim: 'A triad stacks two thirds on a root; a major triad has the major third at the bottom, a minor triad has the minor third at the bottom.',
    probe: 'what makes a triad major or minor, with an example of each',
    gap: 'Three notes played together can sound bright or dark. What decides which?',
    predict: 'Before reading on: C, E and G sound bright together. Which one note would you change to make them sound darker? A guess is fine.',
    explain: {
      text: 'A **triad** is three notes: a root, the third above it and the fifth above it. In a **major** triad the lower third is major: C, E, G. In a **minor** triad it is minor: C, E flat, G. Only the middle note moves, by one semitone. Play the two chords and listen to the change.',
      shown: row([['C4', 'E4', 'G4'], ['C4', 'Eb4', 'G4']], 'w'),
      other: 'On the staff a triad in root position is a snowman: three notes stacked on neighboring lines, or on neighboring spaces. These two are D minor, then D major. The flat or sharp on the middle note is what changes.',
      otherShown: row([['D4', 'F4', 'A4'], ['D4', 'F#4', 'A4']], 'w'),
      hook: null,
    },
    selfExplain: ['In one or two sentences: C major and C minor share two of their three notes. Which note differs, and by how much?', 'The middle note, the third. It is E in C major and E flat in C minor, one semitone lower.'],
    practice: [
      { type: 'music_theory', prompt_md: 'Spell the D major triad, from the root up.', call: "chord_notes('D', 'major')", key: 'D F# A' },
      { type: 'ear_training', prompt_md: 'Listen to the chord. Is it major or minor?', call: 'chord_quality(e1)', key: 'minor', sound: row([['D4', 'F4', 'A4']], 'w'), choices: ['major', 'minor'] },
    ],
    verify: [
      { type: 'notation_read', prompt_md: 'What quality is the chord on the staff?', call: 'chord_quality(e1)', key: 'major', notation: row([['F4', 'A4', 'C5']], 'w') },
      { type: 'ear_training', prompt_md: 'Listen to one more chord. Major or minor?', call: 'chord_quality(e1)', key: 'major', sound: row([['G4', 'B4', 'D5']], 'w'), choices: ['major', 'minor'] },
    ],
  },
];

const QUESTIONS: Question[] = MUSIC_TOPICS.flatMap((t) => [...t.practice, ...t.verify]);
const topicOf = (title: unknown): Topic | undefined => MUSIC_TOPICS.find((t) => String(title ?? '').startsWith(t.title));

/** The concepts of one level of the music course: two in the first teaching unit, three in the second. */
export function demoMusicNodes(unitIndex: number): Topic[] {
  if (unitIndex === 0) return MUSIC_TOPICS.slice(0, 2);
  if (unitIndex === 1) return MUSIC_TOPICS.slice(2, 5);
  return [];
}

/** What the course map says about a music concept, beyond what every sample concept has. */
export function demoMusicNodeFields(topic: Topic): Record<string, unknown> {
  return {
    claim: topic.claim,
    probe: `In your own words, ${topic.kind === 'procedure' ? 'work out' : 'explain'} ${topic.probe}.`,
    exercise_types: topic.kind === 'procedure' ? ['music_theory', 'ear_training', 'free_recall'] : ['music_theory', 'notation_read', 'ear_training', 'free_recall'],
    tools_required: ['music_theory_checker', 'audio_playback', 'notation'],
    practice: topic.ladder ? { variant_template: MUSIC_TEMPLATES[topic.ladder.template], discriminates_from: [], error_bank: [{ error: 'Counting only the notes in between', misconception: 'Leaves out one of the two notes when counting letter names' }] } : null,
  };
}

/** The demo music lesson: for each concept, a question first, the explanation with notation to play, then practice and a check. */
export function demoMusicLesson(input: any): unknown {
  const plan: any[] = input?.teaching_plan ?? [];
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
    rubric: [],
    explanation_md: 'Demo mode: with the real AI engine, a full explanation appears here.',
    distractor_feedback: [],
    misconception_tags: [],
    solicit_explanation: false,
    sources: [],
    est_minutes: minutes,
  });
  const exercise = (nodeId: string, q: Question, hints: unknown[]) => {
    const e = {
      id: id('e'),
      type: q.type,
      prompt_md: q.prompt_md,
      answer: { call: q.call, key: q.key },
      hints,
      ...shared(nodeId, 1),
      ...(q.type === 'notation_read' ? { notation: q.notation } : {}),
      ...(q.type === 'ear_training' ? { sound: q.sound, choices: q.choices ?? [] } : {}),
    };
    exercises.push(e);
    return e.id;
  };

  for (const node of input?.nodes ?? []) {
    const topic = topicOf(node.title) ?? MUSIC_TOPICS[0]!;
    const p = plan.find((x) => x.node_id === node.id) ?? { primary_format: 'text', ladder_start: 'L1' };
    const seg = (kind: string, minutes: number, fields: Record<string, unknown>) => {
      const s = { id: id('s'), node_id: node.id, kind, est_minutes: minutes, ...fields };
      segments.push(s);
      return s;
    };
    seg('open_gap', 0.5, { content_md: topic.gap });
    const predict = seg('predict', 1, { prompt_md: topic.predict, response_kind: 'free_text', choices: [] });

    if (topic.ladder) {
      seg('practice', 6, {
        exercise_ids: topic.practice.map((q) => exercise(node.id, q, HINTS)),
        ladder: {
          start: p.ladder_start ?? 'L1',
          worked_example: { stem_md: topic.ladder.stem, steps: topic.ladder.steps.map(([step_md, licensed_by_md], i) => ({ id: `w${i + 1}`, step_md, licensed_by_md })), final_answer_md: topic.ladder.final },
          principle_step_id: `w${topic.ladder.steps.length}`,
          fallback_instances: [],
        },
      });
      if (!node.practice?.variant_template) variantTemplates.push({ node_id: node.id, template: MUSIC_TEMPLATES[topic.ladder.template], null_reason: null });
      seg('verify', 2, { exercise_ids: topic.verify.map((q) => exercise(node.id, q, [])) });
      reviewItems.push({ id: id('r'), node_id: node.id, source: 'variant_template', prompt_md: null, rubric: [] });
    } else {
      const x = topic.explain!;
      if (topic.kind === 'concept') seg('struggle', 1, { for_segment_id: predict.id, hints: HINTS });
      const other = p.primary_format === 'visual' ? 'text' : 'visual';
      seg('resolve', 3, {
        format: p.primary_format,
        content_md: x.text,
        tts_script: null,
        // The notation is shown with the words whichever format leads: it is the thing being talked about.
        assets: [notation(x.shown)],
        memory_hook_md: x.hook,
        alt_explanations: topic.kind === 'concept' ? [{ format: other, content_md: x.other, tts_script: null, assets: [notation(x.otherShown)] }] : [],
        sources: [],
      });
      if (topic.selfExplain) {
        seg('self_explain', 1.5, { prompt_md: topic.selfExplain[0], model_answer_md: topic.selfExplain[1] });
        seg('connect', 1, { content_md: 'This builds on the note names and the semitone, the smallest step between two notes.', analogy: null });
      }
      seg('practice', 3, { exercise_ids: topic.practice.map((q) => exercise(node.id, q, HINTS)), ladder: null });
      seg('verify', 2, { exercise_ids: topic.verify.map((q) => exercise(node.id, q, [])) });
      reviewItems.push({ id: id('r'), node_id: node.id, source: 'prompt', prompt_md: `From memory: explain ${topic.probe}.`, rubric: RUBRIC });
    }
    seg('close', 0.5, { content_md: 'Next: what does this make possible?' });
  }

  return {
    lesson_id: input?.lesson?.id ?? 'les1',
    title: (input?.nodes ?? []).map((n: any) => String(n.title).split(':')[0]).join('; ').slice(0, 180) || 'Music',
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

/** The demo verifier's answer to a demo music question: the key the lesson states for it. */
export function demoMusicSolution(item: any): string | null {
  return QUESTIONS.find((q) => q.type === item?.type && q.prompt_md === item?.prompt_md)?.key ?? null;
}
