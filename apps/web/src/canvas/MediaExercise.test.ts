import { describe, expect, it, vi } from 'vitest';
import type { Stroke } from '@pace/core/canvas';

// The form's own module reaches for the app's API client; this test is about one pure function of it.
vi.mock('../api', () => ({ api: {} }));
const { mediaDraft } = await import('./MediaExercise');

const stroke: Stroke = { device: 'mouse', points: [[100, 100, 0, 0.5], [400, 120, 200, 0.5]] };

describe('what a picture form holds for an exam to keep', () => {
  it('is the picture while the picture was used last, with no words carried along', () => {
    expect(mediaDraft({ type: 'draw_canvas', strokes: [stroke] }, '', false)).toEqual({ type: 'draw_canvas', strokes: [stroke] });
    // Words typed earlier, then more drawing: the drawing is the answer again.
    expect(mediaDraft({ type: 'draw_canvas', strokes: [stroke] }, 'a few words', false)).toEqual({ type: 'draw_canvas', strokes: [stroke] });
    expect(mediaDraft({ type: 'upload_critique', image_id: '01HZXW3K8Q9V7T2M4N6P8R0S1T' }, 'a few words', false)).toEqual({ type: 'upload_critique', image_id: '01HZXW3K8Q9V7T2M4N6P8R0S1T' });
  });

  it('is the words once words were typed after a picture: exactly what "Use my answer in words" would hand in', () => {
    // If the time ended now, the earlier drawing must not be graded in place of the words on screen.
    expect(mediaDraft({ type: 'draw_canvas', strokes: [stroke] }, 'A closed shape with three sides.', true)).toEqual({ type: 'draw_canvas', strokes: [], text: 'A closed shape with three sides.' });
    expect(mediaDraft({ type: 'upload_critique', image_id: '01HZXW3K8Q9V7T2M4N6P8R0S1T' }, 'Three bars, the tallest for plums.', true)).toEqual({ type: 'upload_critique', image_id: null, text: 'Three bars, the tallest for plums.' });
  });

  it('falls back to the picture when the words were typed and then deleted', () => {
    expect(mediaDraft({ type: 'draw_canvas', strokes: [stroke] }, '   ', true)).toEqual({ type: 'draw_canvas', strokes: [stroke] });
    expect(mediaDraft({ type: 'upload_critique', image_id: null }, '', true)).toEqual({ type: 'upload_critique', image_id: null });
  });
});
