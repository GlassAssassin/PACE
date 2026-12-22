// What the lesson builder is told about the picture exercise types (prompt 08, `media_catalog`).
// Each entry says what the type is for, what its fields mean, the rules code checks, and gives one
// complete example. The examples are real: a test checks that each passes the schema and the rules,
// and Demo mode uses them as its sample exercises.
import { HINT_RUNGS } from '../content/exercise';
import { MAX_UPLOAD_BYTES } from './image';
import type { DrawExercise, UploadExercise } from './schema';
import { CANVAS_MAX_HEIGHT, CANVAS_MIN_HEIGHT, CANVAS_WIDTH } from './strokes';

const hints = (texts: [string, string, string, string]) => HINT_RUNGS.map((rung, i) => ({ rung, text_md: texts[i]! }));
const common = { difficulty: 3, assets: [], accept: [], distractor_feedback: [], misconception_tags: [], solicit_explanation: false, sources: [], est_minutes: 2 };

/** A curve on a pair of axes. Its lowest point is at (500, 450) on a surface 1000 by 600. */
export const PARABOLA_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 600">',
  '<line x1="60" y1="520" x2="940" y2="520" stroke="#64748b" stroke-width="3"/>',
  '<line x1="120" y1="40" x2="120" y2="560" stroke="#64748b" stroke-width="3"/>',
  '<text x="925" y="552" font-size="26" fill="#475569">x</text>',
  '<text x="88" y="62" font-size="26" fill="#475569">y</text>',
  '<path d="M180 130 Q500 770 820 130" fill="none" stroke="#1d4ed8" stroke-width="5"/>',
  '</svg>',
].join('');

export const MARK_EXAMPLE: DrawExercise = {
  ...common,
  id: 'e5',
  node_id: 'n2',
  type: 'draw_canvas',
  prompt_md: 'Mark the lowest point of the curve. Tap it, or draw a small ring around it.',
  canvas: {
    height: 600,
    background_svg: PARABOLA_SVG,
    background_alt: 'A U-shaped curve on a pair of axes. It comes down from the upper left, turns at the middle of the picture a little above the x-axis, and rises to the upper right.',
  },
  answer: {
    kind: 'mark',
    targets: [{ id: 't1', label: 'the lowest point of the curve', shape: { kind: 'circle', cx: 500, cy: 450, r: 45 } }],
    model_answer_md: 'The lowest point is where the curve turns: the bottom of the U, in the middle of the picture.',
  },
  rubric: [{ id: 'c1', criterion: 'Names the turning point at the bottom of the curve as its lowest point', points: 1, core: true }],
  alternative: { prompt_md: 'In words: where on the curve is its lowest point, and how can you tell?' },
  hints: hints([
    'Say in your own words what "lowest" means on a graph.',
    'Follow the curve with your eye from the left. Where does it stop going down?',
    'The lowest point is where the curve changes from falling to rising.',
    'Look at the middle of the picture, just above the horizontal axis.',
  ]),
  explanation_md: 'A curve of this shape falls, turns once and rises. The turn is its lowest point.',
};

export const SKETCH_EXAMPLE: DrawExercise = {
  ...common,
  id: 'e6',
  node_id: 'n2',
  type: 'draw_canvas',
  prompt_md: 'Draw a triangle with one right angle, and mark the right angle with a small square in its corner.',
  canvas: { height: 600, background_svg: null, background_alt: null },
  answer: { kind: 'sketch', model_answer_md: 'A closed shape with three straight sides. Two of the sides meet at a square corner, and a small square is drawn inside that corner.' },
  rubric: [
    { id: 'c1', criterion: 'A closed shape with three sides, two of which meet at a corner that looks square', points: 2, core: true },
    { id: 'c2', criterion: 'The right angle is marked with a small square in its corner', points: 1, core: false },
  ],
  alternative: { prompt_md: 'In words: describe a triangle with one right angle. Which sides meet at the right angle, and how is it usually marked?' },
  hints: hints([
    'Say in your own words what a right angle is.',
    'Think of the corner of a sheet of paper.',
    'Start with two lines that meet like the corner of a sheet of paper, then close the shape.',
    'Draw one line across and one straight up from its end; join their far ends; put a small square where they meet.',
  ]),
  explanation_md: 'A right angle is a square corner. The small square drawn inside it is how a right angle is shown.',
};

export const UPLOAD_EXAMPLE: UploadExercise = {
  ...common,
  id: 'e8',
  node_id: 'n3',
  type: 'upload_critique',
  est_minutes: 6,
  prompt_md: 'On paper, or in any drawing app, draw a bar chart of these three counts: apples 4, pears 2, plums 6. Label each bar. Then take a photo or a screenshot of it and upload it.',
  deliverable: 'A photo or screenshot of your bar chart',
  answer: { model_answer_md: 'Three labeled bars standing on one line. The plums bar is the tallest and the pears bar the shortest, with heights in the proportion 4 to 2 to 6.' },
  rubric: [
    { id: 'c1', criterion: 'Three bars, one each for apples, pears and plums, with heights in the right order (plums tallest, pears shortest)', points: 2, core: true },
    { id: 'c2', criterion: 'Each bar is labeled', points: 1, core: false },
  ],
  alternative: { prompt_md: 'In words: describe the bar chart you would draw. Which bar is tallest, which is shortest, and how do their heights compare?' },
  hints: hints([
    'Say in your own words what the height of a bar stands for.',
    'Which of the three counts is the largest?',
    'Draw a line to stand the bars on, then one bar for each fruit, each as tall as its count.',
    'Make the plums bar 6 units tall, the apples bar 4 and the pears bar 2, and write the fruit under each.',
  ]),
  explanation_md: 'In a bar chart the height of each bar is its count, so the tallest bar belongs to the largest count.',
};

export interface MediaCatalogEntry {
  type: 'draw_canvas' | 'upload_critique';
  use_for: string;
  learner_does: string;
  fields: Record<string, string>;
  rules: string[];
  examples: unknown[];
}

const ALTERNATIVE = 'Either null, or `{ "prompt_md": … }`: the same question for a learner who cannot draw or upload, answered in words and judged by the same rubric. Give one whenever words can show the same understanding. A learner may always skip instead, and a skip is never counted against them.';

/** The picture exercise types this build can run, for the lesson builder's input. Empty when none is available. */
export function mediaCatalog(exerciseTypes: readonly string[]): MediaCatalogEntry[] {
  const entries: MediaCatalogEntry[] = [
    {
      type: 'draw_canvas',
      use_for: 'Answers that are easier to draw than to say: marking a point or a part on a picture, sketching the shape of a graph, drawing or labeling a simple diagram.',
      learner_does: 'Draws on a surface with a mouse, a finger, a pen or the keyboard. They can undo, erase and clear.',
      fields: {
        canvas: `The surface: always ${CANVAS_WIDTH} units wide and \`height\` tall (${CANVAS_MIN_HEIGHT} to ${CANVAS_MAX_HEIGHT}). \`background_svg\` is an optional picture to draw on, as SVG with viewBox "0 0 ${CANVAS_WIDTH} <height>" (shapes and text only); with it, \`background_alt\` describes the picture in words.`,
        'answer (kind "mark")': '`targets`: 1 to 8 regions a right answer marks, each `{ id, label, shape }` where shape is `{ kind: "circle", cx, cy, r }` or `{ kind: "rect", x, y, w, h }` in the surface\'s units. Code decides: every target marked and nothing else is right. Needs a `background_svg`. `model_answer_md` says in words what is marked and why.',
        'answer (kind "sketch")': '`model_answer_md`: what a right drawing shows, in words. The drawing is judged from an image against the `rubric`.',
        rubric: 'Required for a "sketch" answer, and for a "mark" answer that has an `alternative`: criteria that can be judged by looking, exactly one of them core. For a "mark" answer with no `alternative`, leave it empty.',
        alternative: ALTERNATIVE,
      },
      rules: [
        'Use kind "mark" whenever the answer is a place on a picture: code checks it, with no AI call.',
        'A mark region must lie inside the surface, must be at least 25 units from every other region, and all of them together cover less than half of the surface. Make a region generous: at least 40 units across.',
        'Leave width and height off the background <svg> element; its viewBox sets the size.',
        'The prompt of a "mark" exercise says what to mark and how many; it never says where.',
        'A rubric for a sketch names things a person could see in the drawing. It never asks for neatness or artistic skill.',
        'Do not ask for handwriting, long text or exact measurements in a drawing: ask for shape, position and labels of a word or two.',
        'On a practice item give four hints; on a verify item none. The hints never say where a mark goes.',
      ],
      examples: [MARK_EXAMPLE, SKETCH_EXAMPLE],
    },
    {
      type: 'upload_critique',
      use_for: 'Work done outside the app whose result can be seen in one picture: an edit made in another program, a drawing on paper, a layout, a screenshot of a finished task.',
      learner_does: `Does the task, then uploads one PNG, JPEG or WebP picture of the result (${MAX_UPLOAD_BYTES / (1024 * 1024)} MB at most). A photo or a screenshot is fine.`,
      fields: {
        deliverable: 'What to upload, in a few words: "A screenshot of your finished layout".',
        answer: '`model_answer_md`: what a good result shows, in words.',
        rubric: 'Required: criteria that can be judged from one still picture, exactly one of them core.',
        alternative: ALTERNATIVE,
      },
      rules: [
        'Ask only for what one still picture can show. Never ask for a video, a sound, a file of another kind, or several pictures.',
        'Never ask the learner to upload a picture of a person, a document with personal details, or anything private.',
        'The task must be possible with what the learner said they have. Name free or common tools, or allow paper.',
        'On a practice item give four hints; on a verify item none.',
      ],
      examples: [UPLOAD_EXAMPLE],
    },
  ];
  return entries.filter((entry) => exerciseTypes.includes(entry.type));
}
