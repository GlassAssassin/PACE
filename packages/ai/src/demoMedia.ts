// Demo mode's picture exercises. A skill whose name mentions drawing, sketching, diagrams, graphs or
// design gets the plain sample course with these added: a picture to mark (code decides), a drawing
// judged as an image, and an upload judged as an image. Every other skill is unchanged.
//
// The sample grader for pictures never looks at one. It goes by what code already knows: how many
// strokes a drawing has, and how large an uploaded picture is. Its feedback says so.
import { MARK_EXAMPLE, SKETCH_EXAMPLE, UPLOAD_EXAMPLE, type StructuredRequest } from '@pace/core';

export const showsPictures = (title: unknown): boolean => /\b(drawing|draw|sketch|sketching|diagram|diagrams|graph|graphs|design|pictures?)\b/i.test(String(title ?? ''));

const HINTS = [
  { rung: 'H1', text_md: 'Read the question again and say it in your own words.' },
  { rung: 'H2', text_md: 'Think back to how the idea was explained a moment ago.' },
  { rung: 'H3', text_md: 'Picture the finished answer before you start it.' },
  { rung: 'H4', text_md: 'Begin with the part you are surest of, then add the rest.' },
];

type Sample = Record<string, unknown>;
const practice = (sample: Sample, id: string, nodeId: string): Sample => ({ ...structuredClone(sample), id, node_id: nodeId, hints: HINTS });
const fromMemory = (sample: Sample, id: string, nodeId: string, prompt_md: string): Sample => ({ ...structuredClone(sample), id, node_id: nodeId, hints: [], prompt_md });

/**
 * The picture exercises one sample concept or fact gets. An idea is practiced by marking a picture
 * and by drawing, and checked from memory the same two ways; a term is practiced and checked by
 * doing a small task and uploading the result.
 */
export function demoMediaExercises(kind: 'concept' | 'fact', nodeId: string, newId: () => string): { practice: Sample[]; verify: Sample[] } {
  if (kind === 'fact') {
    return {
      practice: [practice(UPLOAD_EXAMPLE, newId(), nodeId)],
      verify: [
        fromMemory(UPLOAD_EXAMPLE, newId(), nodeId, 'From memory: draw a bar chart of three counts of your own choosing, with one bar clearly the tallest, and label each bar. Take a photo or a screenshot of it and upload it.'),
      ],
    };
  }
  return {
    practice: [practice(MARK_EXAMPLE, newId(), nodeId), practice(SKETCH_EXAMPLE, newId(), nodeId)],
    verify: [
      fromMemory(MARK_EXAMPLE, newId(), nodeId, 'From memory: mark the point where this curve turns.'),
      fromMemory(SKETCH_EXAMPLE, newId(), nodeId, 'From memory: draw a triangle with one right angle, and mark the right angle the usual way.'),
    ],
  };
}

const SIDE_FOR_FULL_MARKS = 200;

/**
 * The demo grader for a picture. A drawing of two or more strokes, or an upload at least 200 pixels
 * on each side, is a full answer; anything less is a partial one. With no picture in the request it
 * says it could not see one. It never looks at the picture itself. A project handed in as several
 * pictures is full when every one of them is that large.
 */
export function demoImageGrade(input: any, req?: StructuredRequest): unknown {
  const arrived = new Set((req?.images ?? []).map((i) => i.mediaId));
  return {
    results: (input?.items ?? []).map((it: any) => {
      const rubric: { id: string; points: number; core: boolean }[] = it.item?.rubric ?? [];
      const image = it.image ?? {};
      // A level's project may be several pictures, judged together (`images`): every one must have arrived, and the smallest decides.
      const pictures: any[] = Array.isArray(it.images) && it.images.length > 0 ? it.images : [image];
      const seen = pictures.every((p) => arrived.has(p.media_id));
      const drawn = image.made_with === 'canvas';
      const strokes = Number(it.tool_results?.[0]?.strokes ?? 0);
      const full = drawn ? strokes >= 2 : Math.min(...pictures.map((p) => Math.min(Number(p.width ?? 0), Number(p.height ?? 0)))) >= SIDE_FOR_FULL_MARKS;
      const level = !seen ? 'ungradable' : full ? 'recalled' : 'partial';
      const met = (c: { core: boolean }) => level === 'recalled' || (level === 'partial' && c.core);
      return {
        sid: it.sid,
        grade: level,
        criteria: level === 'ungradable' ? [] : rubric.map((c) => ({ criterion_id: c.id, status: met(c) ? 'met' : 'missed', points_awarded: met(c) ? c.points : 0, note: met(c) ? 'Present.' : 'Missing.' })),
        error_class: null,
        misconceptions: [],
        rubric_notes: 'Demo mode: the sample grader does not look at the picture.',
        probe_gap: [],
        feedback_line:
          level === 'recalled'
            ? 'Demo mode: counted as complete. The sample grader does not look at the picture; the real AI engine would.'
            : drawn
              ? 'Demo mode: counted as partly there, because the drawing has a single stroke. The sample grader does not look at the picture.'
              : 'Demo mode: counted as partly there, because the picture is small. The sample grader does not look at the picture.',
        ungradable_reason: level === 'ungradable' ? 'No picture arrived with this request, so it was not graded. Try again. It does not count against you.' : null,
        measurement_caveat: null,
        unverified_by_execution: false,
        appeal_outcome: null,
        agrees_with_tutor: null,
      };
    }),
    warnings: [],
  };
}
