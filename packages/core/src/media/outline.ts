// Strokes as shapes: `perfect-freehand` turns a stroke's points into the outline of a pen line, and
// this file writes that outline as an SVG path. The browser draws with it, and the server makes
// the picture a grader is shown from the very same paths, so both look alike.
import { getStroke } from 'perfect-freehand';
import { CANVAS_WIDTH, type Stroke } from './strokes';

/** How thick the pen is, in canvas units. */
export const PEN_SIZE = 7;
/** A single tap is drawn as a dot this wide, so a mark is easy to see. */
const DOT_SIZE = 14;

const n = (value: number): string => (Math.round(value * 100) / 100).toString();

/** The outline of one stroke as SVG path data. Filled, not stroked. */
export function strokePath(stroke: Stroke): string {
  const dot = stroke.points.length === 1;
  const outline = getStroke(
    stroke.points.map(([x, y, , p]) => [x, y, p]),
    {
      size: dot ? DOT_SIZE : PEN_SIZE,
      thinning: 0.45,
      smoothing: 0.5,
      streamline: 0.4,
      // Only a pen measures pressure. For the rest the line's width follows its speed.
      simulatePressure: stroke.device !== 'pen',
      last: true,
    },
  );
  if (outline.length < 2) return '';
  // Each outline point is joined to the next by a curve through their midpoint, which rounds the corners.
  let d = `M${n(outline[0]![0]!)} ${n(outline[0]![1]!)} Q`;
  for (let i = 0; i < outline.length; i++) {
    const [x0, y0] = outline[i] as [number, number];
    const [x1, y1] = outline[(i + 1) % outline.length] as [number, number];
    d += `${n(x0)} ${n(y0)} ${n((x0 + x1) / 2)} ${n((y0 + y1) / 2)} `;
  }
  return `${d}Z`;
}

/**
 * The strokes alone as an SVG document on a clear background, `height` units tall. The server lays
 * it over white (and over the exercise's own picture, when it has one) to make the image a grader sees.
 * Only numbers computed here go into it: no text from a learner or a model.
 */
export function strokesSvg(strokes: readonly Stroke[], height: number): string {
  const paths = strokes
    .map(strokePath)
    .filter(Boolean)
    .map((d) => `<path d="${d}" fill="#111111"/>`)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS_WIDTH}" height="${height}" viewBox="0 0 ${CANVAS_WIDTH} ${height}">${paths}</svg>`;
}
