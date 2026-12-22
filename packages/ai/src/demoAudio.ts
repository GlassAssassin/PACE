// Demo mode's sound-input course. A skill whose name mentions singing, speaking aloud or a sound
// check gets these concepts and lessons instead of the plain sample: singing a note back, clapping
// a rhythm, playing a short tune on a MIDI keyboard or to the microphone, saying a phrase and
// typing what a voice says. Every other skill is unchanged.
//
// Each check that needs a microphone, a keyboard or a voice names another question that needs none
// (`alternative_id`), as the lesson checks require.

export const showsAudio = (title: unknown): boolean => /\b(singing|speaking aloud|sound check)\b/i.test(String(title ?? ''));

interface Spec {
  clef: 'treble' | 'bass';
  key: string;
  meter: string | null;
  tempo: number;
  events: { notes: string[]; duration: string }[];
}
const row = (notes: string[][], duration: string, tempo = 80): Spec => ({ clef: 'treble', key: 'C', meter: null, tempo, events: notes.map((n) => ({ notes: n, duration })) });
const notation = (spec: Spec) => ({ kind: 'notation', content: JSON.stringify(spec), alt_text: null, language: null });

const SAY_IT_DIAGRAM = {
  kind: 'mermaid',
  content: ['flowchart LR', '  A[Read the phrase] --> B[Cover it]', '  B --> C[Say it from memory]', '  C --> D[Check it]', '  D -->|not yet| B'].join('\n'),
  alt_text: 'A loop: read the phrase, cover it, say it from memory, check it, and cover it again if it was not right yet.',
  language: null,
};

const HINTS = [
  { rung: 'H1', text_md: 'Read the question again and say it in your own words.' },
  { rung: 'H2', text_md: 'Think back to how the idea was explained a moment ago.' },
  { rung: 'H3', text_md: 'Go slowly the first time. Getting it right matters more than getting it fast.' },
  { rung: 'H4', text_md: 'Listen to the example once more, then try straight away while it is fresh.' },
];
const RUBRIC = [
  { id: 'c1', criterion: 'States the central idea correctly', points: 2, core: true },
  { id: 'c2', criterion: 'Gives the reason it holds', points: 1, core: false },
];

/** One sound-input question as the demo writes it: its type and the fields that type adds. */
type Question = { prompt_md: string; alternative?: string; explanation?: string } & (
  | { type: 'sing_pitch'; reference: boolean; answer: { notes: string[]; tolerance_cents: number; any_octave: boolean } }
  | { type: 'rhythm_tap'; answer: { pattern: string[]; tempo: number; tolerance_ms: number; count_in_beats: number } }
  | { type: 'play_along_mic'; answer: { notes: { pitch: string | null; duration: string }[]; tempo: number; tolerance_ms: number; tolerance_cents: number; any_octave: boolean; count_in_beats: number } }
  | { type: 'play_along_midi'; answer: { events: { notes: string[]; duration: string }[]; tempo: number; timing: 'strict' | 'free'; tolerance_ms: number; dynamics: 'any' | 'soft' | 'loud'; count_in_beats: number } }
  | { type: 'speak_phrase'; accept?: string[]; answer: { phrase: string; language: string; shown: boolean } }
  | { type: 'dictation'; accept?: string[]; answer: { text: string; language: string } }
);

interface Topic {
  id: string;
  title: string;
  strand: string;
  claim: string;
  probe: string;
  gap: string;
  predict: string;
  explain: { text: string; shown: Spec | null; other: string; hook: string | null };
  selfExplain: [string, string];
  practice: Question[];
  verify: Question[];
  tools: string[];
}

export const AUDIO_TOPICS: Topic[] = [
  {
    id: 'match-pitch',
    title: 'Matching a pitch: singing a note back',
    strand: 'ideas',
    claim: 'Matching a pitch means making your voice vibrate at the same rate as the note you hear, so the two blend into one sound.',
    probe: 'what it means to match a pitch, and how you can tell when you are flat or sharp',
    gap: 'You hear a note and sing it back. How do you know whether you hit it?',
    predict: 'Before reading on: when your note is a little too low, what do you think you hear against the note you are copying? A guess is fine.',
    explain: {
      text: 'A note has a **pitch**: how high or low it sounds. You **match** a pitch when your voice sits at the same height as the note you hear, so the two blend into one. If you are a little **flat** (too low) or **sharp** (too high), the two rub against each other and you hear a slow wobble. Play the note, hum it quietly, then slide up or down until the wobble goes.',
      shown: row([['A3']], 'w', 60),
      other: 'Think of two people pushing a swing. When both push at the same moment, the swing goes smoothly. When one is slightly early, the pushes fight. Two sounds at almost the same pitch fight in the same way, and that is the wobble you hear.',
      hook: 'Same height, no wobble.',
    },
    selfExplain: ['In one or two sentences: what do you hear when your note is close to the one you are copying, but not on it?', 'A slow wobble, because the two sounds are almost but not quite at the same pitch. It stops when they match.'],
    practice: [{ type: 'sing_pitch', prompt_md: 'Play the note, then sing or hum it back and hold it for a second or two. Any octave that suits your voice is fine.', reference: true, answer: { notes: ['A3'], tolerance_cents: 50, any_octave: true } }],
    verify: [
      {
        type: 'sing_pitch',
        prompt_md: 'Play the note once, then sing it back and hold it. Any octave that suits your voice is fine.',
        reference: true,
        answer: { notes: ['C4'], tolerance_cents: 50, any_octave: true },
        alternative: 'From memory: what does it mean to match a pitch, and what do you hear when you are slightly flat?',
      },
    ],
    tools: ['mic_pitch', 'audio_playback'],
  },
  {
    id: 'steady-beat',
    title: 'Keeping a beat: clapping a rhythm',
    strand: 'ideas',
    claim: 'A rhythm is a pattern of long and short sounds measured against a steady beat; a quarter note lasts one beat and an eighth note half of one.',
    probe: 'how a quarter note and an eighth note relate to the beat',
    gap: 'A metronome ticks evenly. How do long and short notes fit against it?',
    predict: 'Before reading on: if a quarter note lasts one tick, how many eighth notes fit in one tick? A guess is fine.',
    explain: {
      text: 'The **beat** is the steady tick you tap your foot to. A **quarter note** lasts one beat. An **eighth note** lasts half a beat, so two of them fit in one tick. Play the example and count along: "one, two, three-and, four".',
      shown: row([['B4'], ['B4'], ['B4'], ['B4'], ['B4']], 'q', 90),
      other: 'Picture walking. Each step is a beat, a quarter note. Now take two quick steps in the time of one: those are eighth notes. The walk keeps the same speed; only how many steps you fit in changes.',
      hook: 'Two eighths to a beat.',
    },
    selfExplain: ['In one or two sentences: why do two eighth notes take the same time as one quarter note?', 'Because an eighth note lasts half a beat and a quarter note lasts a whole beat, and two halves make one.'],
    practice: [{ type: 'rhythm_tap', prompt_md: 'Clap or tap this rhythm with the count: quarter, quarter, two eighths, quarter.', answer: { pattern: ['q', 'q', 'e', 'e', 'q'], tempo: 90, tolerance_ms: 90, count_in_beats: 4 } }],
    verify: [
      {
        type: 'rhythm_tap',
        prompt_md: 'Clap or tap this one with the count.',
        answer: { pattern: ['q', 'e', 'e', 'q', 'q'], tempo: 90, tolerance_ms: 90, count_in_beats: 4 },
        alternative: 'From memory: how long does an eighth note last against the beat, and how many fit in one quarter note?',
      },
    ],
    tools: ['mic_pitch', 'audio_playback', 'notation'],
  },
  {
    id: 'short-tune',
    title: 'Playing a short tune: the right notes in order',
    strand: 'ideas',
    claim: 'A tune is its notes in order and in time; playing it means pressing the right keys, one after another, each on its beat.',
    probe: 'what two things make a tune right when you play it',
    gap: 'Three notes on a page. What has to be true for them to come out as the tune?',
    predict: 'Before reading on: if you play the right notes but in the wrong order, is it still the same tune? Say why. A guess is fine.',
    explain: {
      text: 'To play a tune you need two things: the **right notes** and the **right order**, each on its beat. These three notes go up by step: C, D, E. Play the example, then find middle C on your keyboard (just left of the pair of black keys nearest the middle) and step up from there.',
      shown: row([['C4'], ['D4'], ['E4']], 'q', 80),
      other: 'A tune is like a phone number. The same digits in another order reach someone else. The notes are the digits, and the order is what makes it this tune and not another.',
      hook: null,
    },
    selfExplain: ['In one or two sentences: which two things have to be right for a played tune to be the tune on the page?', 'The notes themselves and their order in time. The same notes in another order, or at the wrong moments, are a different tune.'],
    practice: [
      {
        type: 'play_along_midi',
        prompt_md: 'Play these three notes on your MIDI keyboard, in order. Take your time: only the notes and their order count here.',
        answer: { events: [{ notes: ['C4'], duration: 'q' }, { notes: ['D4'], duration: 'q' }, { notes: ['E4'], duration: 'q' }], tempo: 80, timing: 'free', tolerance_ms: 120, dynamics: 'any', count_in_beats: 4 },
      },
      {
        type: 'play_along_mic',
        prompt_md: 'Now with the count, to the microphone: sing or play these four notes, one on each beat.',
        answer: { notes: [{ pitch: 'C4', duration: 'q' }, { pitch: 'D4', duration: 'q' }, { pitch: 'E4', duration: 'q' }, { pitch: 'C4', duration: 'q' }], tempo: 72, tolerance_ms: 120, tolerance_cents: 60, any_octave: true, count_in_beats: 4 },
      },
    ],
    verify: [
      {
        type: 'play_along_midi',
        prompt_md: 'Play these notes on your MIDI keyboard with the count, each on its beat, ending on the chord.',
        answer: { events: [{ notes: ['C4'], duration: 'q' }, { notes: ['E4'], duration: 'q' }, { notes: ['G4'], duration: 'q' }, { notes: ['C4', 'E4', 'G4'], duration: 'h' }], tempo: 80, timing: 'strict', tolerance_ms: 120, dynamics: 'any', count_in_beats: 4 },
        alternative: 'From memory: name the two things that must be right for a played tune to match the page, and say what happens if one is wrong.',
      },
    ],
    tools: ['midi', 'mic_pitch', 'audio_playback', 'notation'],
  },
  {
    id: 'say-phrase',
    title: 'Saying a phrase aloud, and hearing one',
    strand: 'ideas',
    claim: 'Saying a phrase aloud from memory, and writing down a phrase you hear, both strengthen recall more than reading it again.',
    probe: 'why saying a phrase aloud from memory helps more than reading it again',
    gap: 'You can read a sentence ten times, or say it once from memory. Which one leaves more behind?',
    predict: 'Before reading on: which do you think you will remember better tomorrow, a phrase you read twice or a phrase you said aloud once from memory? Say why. A guess is fine.',
    explain: {
      text: 'This lesson has a motto: **Practice makes progress.** Saying something aloud **from memory** makes you rebuild it, and rebuilding is what makes a memory stronger. Reading it again only feels like learning. The same goes for writing down what you **hear**: you have to hold the words in mind and rebuild them.',
      shown: null,
      other: 'Think of a path across a field. Reading is looking at the path. Saying the phrase from memory is walking it: every walk wears the path in a little more, and next time it is easier to find.',
      hook: 'Say it, don’t just see it.',
    },
    selfExplain: ['In one or two sentences: why does saying a phrase from memory help more than reading it again?', 'Because saying it from memory makes you rebuild it, and the effort of rebuilding strengthens the memory. Reading again does not.'],
    practice: [
      { type: 'speak_phrase', prompt_md: 'Read this sentence aloud, at an everyday pace.', answer: { phrase: 'The quick brown fox jumps over the lazy dog.', language: 'en-US', shown: true } },
      { type: 'dictation', prompt_md: 'Listen to the sentence, then type exactly what you hear.', answer: { text: 'The train leaves at seven.', language: 'en-US' }, accept: ['The train leaves at 7.', 'The train leaves at 7'] },
    ],
    verify: [
      {
        type: 'speak_phrase',
        prompt_md: 'From memory: say this lesson’s motto aloud. It has three words.',
        answer: { phrase: 'Practice makes progress', language: 'en-US', shown: false },
        alternative: 'From memory: type this lesson’s three-word motto, and say in a sentence why saying it aloud helps you keep it.',
        explanation: 'The motto is "Practice makes progress." Saying it from memory is itself the practice it describes.',
      },
    ],
    tools: ['speech_recognition', 'text_to_speech', 'pronunciation'],
  },
  {
    id: 'soft-loud',
    title: 'Soft and loud: playing with touch',
    strand: 'ideas',
    claim: 'On a keyboard, how fast a key goes down decides how loud the note is; the same notes can be played softly or firmly.',
    probe: 'what you change in your hand to play the same notes more softly',
    gap: 'The same three notes can whisper or shout. What changes in your hand?',
    predict: 'Before reading on: to play a note more softly, do you press the key more slowly, or less far? A guess is fine.',
    explain: {
      text: 'A keyboard measures how **fast** each key goes down, and plays the note louder the faster it moves. To play **softly**, let the key down slowly; to play **firmly**, drop your finger into it. The notes and the timing stay exactly the same. Play the example, then try it both ways.',
      shown: row([['C4'], ['D4'], ['E4']], 'q', 80),
      other: 'It is like closing a door. Push it slowly and it clicks shut; swing it and it bangs. Same door, same distance: only the speed is different.',
      hook: 'Slow key, soft note.',
    },
    selfExplain: ['In one or two sentences: what do you change to play the same notes more softly?', 'How fast the keys go down. A key pressed slowly sounds soft; the notes and their timing do not change.'],
    practice: [
      {
        type: 'play_along_midi',
        prompt_md: 'Play these three notes softly, in order.',
        answer: { events: [{ notes: ['C4'], duration: 'q' }, { notes: ['D4'], duration: 'q' }, { notes: ['E4'], duration: 'q' }], tempo: 80, timing: 'free', tolerance_ms: 120, dynamics: 'soft', count_in_beats: 4 },
      },
    ],
    verify: [
      {
        type: 'play_along_midi',
        prompt_md: 'Play these three notes firmly, in order.',
        answer: { events: [{ notes: ['C4'], duration: 'q' }, { notes: ['D4'], duration: 'q' }, { notes: ['E4'], duration: 'q' }], tempo: 80, timing: 'free', tolerance_ms: 120, dynamics: 'loud', count_in_beats: 4 },
        alternative: 'From memory: what does a keyboard measure to decide how loud a note is, and how do you play softly?',
      },
    ],
    tools: ['midi', 'audio_playback', 'notation'],
  },
];

/**
 * Each concept's transfer question as a sound question: the same idea in a setting the lesson did
 * not use. The course map carries it beside the written question (`transfer_item`).
 */
const TRANSFER: Record<string, Question> = {
  'match-pitch': {
    type: 'sing_pitch',
    prompt_md: 'Demo mode, a new setting: a friend hums this note to start a song. Play it once, then sing it back and hold it. Any octave that suits your voice is fine.',
    reference: true,
    answer: { notes: ['E4'], tolerance_cents: 50, any_octave: true },
  },
  'steady-beat': {
    type: 'rhythm_tap',
    prompt_md: 'Demo mode, a new setting: a knock on a door that you have not practiced. Clap or tap it with the count.',
    answer: { pattern: ['e', 'e', 'q', 'q', 'q'], tempo: 90, tolerance_ms: 90, count_in_beats: 4 },
  },
  'short-tune': {
    type: 'play_along_midi',
    prompt_md: 'Demo mode, a new setting: these three notes go down by step. Play them on your MIDI keyboard, in order.',
    answer: { events: [{ notes: ['E4'], duration: 'q' }, { notes: ['D4'], duration: 'q' }, { notes: ['C4'], duration: 'q' }], tempo: 80, timing: 'free', tolerance_ms: 120, dynamics: 'any', count_in_beats: 4 },
  },
  'say-phrase': {
    type: 'speak_phrase',
    prompt_md: 'Demo mode, a new setting: a friend asks for one piece of advice about learning. From memory, say aloud the three-word motto of this course.',
    answer: { phrase: 'Practice makes progress', language: 'en-US', shown: false },
  },
  'soft-loud': {
    type: 'play_along_midi',
    prompt_md: 'Demo mode, a new setting: a lullaby. Play these three notes softly, in order.',
    answer: { events: [{ notes: ['G4'], duration: 'q' }, { notes: ['E4'], duration: 'q' }, { notes: ['C4'], duration: 'q' }], tempo: 80, timing: 'free', tolerance_ms: 120, dynamics: 'soft', count_in_beats: 4 },
  },
};

/** One sound question for the demo exam, in a wording and with an answer of its own for each sitting. */
export function demoSoundExamItem(type: string, n: number): Record<string, unknown> | null {
  const pick = <T,>(options: T[]): T => options[n % options.length]!;
  switch (type) {
    case 'sing_pitch':
      return { type, prompt_md: `Demo exam ${n}: play the note once, then sing it back and hold it. Any octave that suits your voice is fine.`, reference: true, answer: { notes: [pick(['D4', 'E4', 'F4', 'G4'])], tolerance_cents: 50, any_octave: true } };
    case 'rhythm_tap':
      return { type, prompt_md: `Demo exam ${n}: clap or tap this rhythm with the count.`, answer: { pattern: pick([['q', 'q', 'q', 'e', 'e'], ['e', 'e', 'q', 'e', 'e', 'q'], ['q', 'e', 'e', 'e', 'e', 'q']]), tempo: 90, tolerance_ms: 90, count_in_beats: 4 } };
    case 'play_along_mic':
      return {
        type,
        prompt_md: `Demo exam ${n}: with the count, sing or play these notes to the microphone, one on each beat.`,
        answer: { notes: pick([['C4', 'E4', 'D4'], ['E4', 'D4', 'C4'], ['D4', 'C4', 'E4']]).map((pitch) => ({ pitch, duration: 'q' })), tempo: 72, tolerance_ms: 120, tolerance_cents: 60, any_octave: true, count_in_beats: 4 },
      };
    case 'play_along_midi':
      return {
        type,
        prompt_md: `Demo exam ${n}: play these three notes on your MIDI keyboard, in order. Take your time: only the notes and their order count.`,
        answer: { events: pick([['E4', 'D4', 'C4'], ['C4', 'E4', 'G4'], ['G4', 'E4', 'C4']]).map((note) => ({ notes: [note], duration: 'q' })), tempo: 80, timing: 'free', tolerance_ms: 120, dynamics: 'any', count_in_beats: 4 },
      };
    case 'speak_phrase':
      return { type, prompt_md: `Demo exam ${n}: from memory, say aloud the three-word motto from the lesson on saying a phrase.`, answer: { phrase: 'Practice makes progress', language: 'en-US', shown: false } };
    default:
      return null;
  }
}

const topicOf = (title: unknown): Topic | undefined => AUDIO_TOPICS.find((t) => String(title ?? '').startsWith(t.title));

/** The concepts of one level: four short ones in the first teaching unit (one lesson), one in the second. */
export function demoAudioNodes(unitIndex: number): Topic[] {
  if (unitIndex === 0) return AUDIO_TOPICS.slice(0, 4);
  if (unitIndex === 1) return AUDIO_TOPICS.slice(4);
  return [];
}

/** What the course map says about a sound-input concept, beyond what every sample concept has. */
export function demoAudioNodeFields(topic: Topic): Record<string, unknown> {
  return {
    claim: topic.claim,
    probe: `In your own words, explain ${topic.probe}.`,
    exercise_types: [...new Set([...topic.practice, ...topic.verify].map((q) => q.type)), 'free_recall'],
    // The idea's question in a new setting, as a sound question. The written one beside it is asked where there is no sensor.
    transfer_item: TRANSFER[topic.id] ?? null,
    tools_required: topic.tools,
    // Short concepts, so the first four fit one sitting and the demo lesson shows every sound-input type.
    est_minutes: 6,
  };
}

/** The demo sound-input lesson: for each concept, a question first, the explanation, then practice and a check. */
export function demoAudioLesson(input: any): unknown {
  const plan: any[] = input?.teaching_plan ?? [];
  let counter = 0;
  const id = (prefix: string) => `${prefix}${++counter}`;
  const segments: any[] = [];
  const exercises: any[] = [];
  const reviewItems: any[] = [];
  const shared = (nodeId: string, minutes: number) => ({
    node_id: nodeId,
    difficulty: 3,
    assets: [],
    accept: [],
    rubric: [],
    explanation_md: 'Demo mode: with the real AI engine, a fuller explanation appears here.',
    distractor_feedback: [],
    misconception_tags: [],
    solicit_explanation: false,
    sources: [],
    est_minutes: minutes,
  });
  /** Adds a sound-input question and, when it names one, the typed question that can stand in for it. */
  const exercise = (nodeId: string, q: Question, hints: unknown[]) => {
    const { alternative, explanation, ...fields } = q;
    let alternativeId: string | null = null;
    if (alternative) {
      alternativeId = id('e');
      exercises.push({ id: alternativeId, type: 'free_recall', prompt_md: alternative, answer: { model_answer_md: 'A complete answer states the idea and why it holds.' }, hints, ...shared(nodeId, 1.5), rubric: RUBRIC });
    }
    const e = { id: id('e'), hints, ...shared(nodeId, 1), ...fields, alternative_id: alternativeId, ...(explanation ? { explanation_md: explanation } : {}) };
    exercises.push(e);
    return e.id;
  };

  for (const node of input?.nodes ?? []) {
    const topic = topicOf(node.title) ?? AUDIO_TOPICS[0]!;
    const p = plan.find((x) => x.node_id === node.id) ?? { primary_format: 'text' };
    const seg = (kind: string, minutes: number, fields: Record<string, unknown>) => {
      const s = { id: id('s'), node_id: node.id, kind, est_minutes: minutes, ...fields };
      segments.push(s);
      return s;
    };
    seg('open_gap', 0.5, { content_md: topic.gap });
    const predict = seg('predict', 1, { prompt_md: topic.predict, response_kind: 'free_text', choices: [] });
    seg('struggle', 1, { for_segment_id: predict.id, hints: HINTS });
    const x = topic.explain;
    const picture = x.shown ? notation(x.shown) : SAY_IT_DIAGRAM;
    const other = p.primary_format === 'visual' ? 'text' : 'visual';
    seg('resolve', 2, {
      format: p.primary_format,
      content_md: x.text,
      tts_script: null,
      // Something to look at whichever format leads: the notes being talked about, or a small diagram of the idea.
      assets: [picture],
      memory_hook_md: x.hook,
      // The other format, as every concept needs; a visual one carries the picture too.
      alt_explanations: [{ format: other, content_md: x.other, tts_script: null, assets: other === 'visual' ? [picture] : [] }],
      sources: [],
    });
    seg('self_explain', 1, { prompt_md: topic.selfExplain[0], model_answer_md: topic.selfExplain[1] });
    seg('practice', 2, { exercise_ids: topic.practice.map((q) => exercise(node.id, q, HINTS)), ladder: null });
    const checks = topic.verify.map((q) => exercise(node.id, q, []));
    seg('verify', 2, { exercise_ids: checks });
    const reviewId = id('r');
    reviewItems.push({ id: reviewId, node_id: node.id, source: 'prompt', prompt_md: `From memory: explain ${topic.probe}.`, rubric: RUBRIC });
    // Reviewed in the form it was checked in: the same sound question comes back, two reviews in every three.
    reviewItems.push({ id: `${reviewId}x`, node_id: node.id, source: 'exercise', exercise_id: checks[0], prompt_md: null, rubric: [] });
    seg('close', 0.5, { content_md: 'Next: what does this make possible?' });
  }

  return {
    lesson_id: input?.lesson?.id ?? 'les1',
    title: (input?.nodes ?? []).map((n: any) => String(n.title).split(':')[0]).join('; ').slice(0, 180) || 'Sound',
    segments,
    exercises,
    review_items: reviewItems,
    variant_templates: [],
    search_suggestions: [],
    safety_notes: [],
    uncertain_items: [],
    warnings: input?.verifier_feedback ? ['Rewritten after the independent review.'] : [],
  };
}
