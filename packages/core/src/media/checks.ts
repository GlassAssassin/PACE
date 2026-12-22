// What code checks about a picture exercise before a lesson that holds one is stored (the `checked`
// stage, spec/04 §4.7), and the one rule for the picture a learner draws on.
import type { RubricRow } from '../content/exercise';
import { regionsCollide } from './marks';
import type { DrawExercise, MediaExercise } from './schema';
import { CANVAS_WIDTH } from './strokes';

/** Elements a background picture may use: shapes, text and grouping. The same list the lesson's other SVG is held to. */
const SVG_ELEMENTS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'defs',
  'lineargradient', 'radialgradient', 'stop', 'title', 'desc', 'marker', 'clippath', 'pattern', 'mask', 'filter',
]);

/**
 * Why a background picture can't be used, or null when it can. It may hold shapes and text only:
 * no scripts, links, images, animation, styles that fetch, entities or outside references. The
 * browser shows it through the app's safe SVG renderer; the server draws it into the picture a
 * grader sees, and checks it again with this before it does, whatever the lesson's own checks said.
 */
export function backgroundProblem(svg: string, height: number): string | null {
  if (!/^\s*<svg[\s>]/i.test(svg)) return 'must start with <svg';
  // Declarations and processing instructions have no place in it (an entity could pull in a file).
  if (/<[!?]/.test(svg.replace(/<!--[\s\S]*?-->/g, ''))) return 'may not contain declarations or processing instructions (<!DOCTYPE, <!ENTITY, <?xml …)';
  const tags = [...svg.matchAll(/<\s*([A-Za-z][\w:-]*)/g)].map((m) => m[1]!.toLowerCase());
  const stray = tags.find((t) => !SVG_ELEMENTS.has(t) && !/^fe[a-z]+$/.test(t));
  if (stray) return `may contain shapes and text only; remove <${stray}>`;
  if (/\son\w+\s*=|href\s*=|url\(\s*['"]?(?!#)|@import|javascript:/i.test(svg)) return 'may contain shapes and text only (no scripts, links, images or external references)';
  const box = /<svg[^>]*\sviewBox\s*=\s*["']\s*0[\s,]+0[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/i.exec(svg);
  if (!box || Number(box[1]) !== CANVAS_WIDTH || Number(box[2]) !== height) return `needs viewBox="0 0 ${CANVAS_WIDTH} ${height}", so that it lines up with the drawing surface`;
  // The viewBox sets the size. A width or height of its own could make the picture enormous when it is drawn for a grader.
  const rootTag = /^\s*<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  for (const [name, wanted] of [['width', CANVAS_WIDTH], ['height', height]] as const) {
    const given = new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(rootTag)?.[1];
    if (given !== undefined && given.trim() !== String(wanted) && given.trim() !== '100%') return `leave ${name} off the <svg> element (the viewBox sets the size), or make it ${wanted}`;
  }
  return null;
}

/** A background that is safe to draw, or null. */
export const safeBackground = (e: Pick<DrawExercise, 'canvas'>): string | null =>
  e.canvas.background_svg && backgroundProblem(e.canvas.background_svg, e.canvas.height) === null ? e.canvas.background_svg : null;

function checkOpenRubric(at: string, rubric: RubricRow[], issues: string[]): void {
  const cores = rubric.filter((r) => r.core).length;
  if (rubric.length === 0) issues.push(`${at}.rubric: a picture judged by a grader needs a rubric`);
  else if (cores !== 1) issues.push(`${at}.rubric: exactly one criterion must be core, found ${cores}`);
  const ids = rubric.map((r) => r.id);
  for (const d of new Set(ids.filter((x, i) => ids.indexOf(x) !== i))) issues.push(`${at}.rubric: the id "${d}" is used twice`);
}

/** The code checks for one picture exercise. Problems are added to `issues` and go back to the builder. */
export function checkMediaExercise(at: string, e: MediaExercise, issues: string[]): void {
  // A grader reads the rubric whenever the answer is a picture it must judge, or words given instead.
  const graded = e.type === 'upload_critique' || e.answer.kind === 'sketch' || e.alternative !== null;
  if (graded) checkOpenRubric(at, e.rubric, issues);
  else if (e.rubric.length > 0) issues.push(`${at}.rubric: marks are checked by code; leave the rubric empty unless the exercise has an "alternative" answered in words`);
  if (e.type === 'upload_critique') return;

  const { height, background_svg: svg, background_alt: alt } = e.canvas;
  if (svg) {
    const problem = backgroundProblem(svg, height);
    if (problem) issues.push(`${at}.canvas.background_svg: ${problem}`);
    if (!alt?.trim()) issues.push(`${at}.canvas.background_alt: a picture to draw on needs its description in words`);
  }
  if (e.answer.kind !== 'mark') return;
  // To mark something, there must be something to mark.
  if (!svg) issues.push(`${at}.canvas.background_svg: a "mark" answer needs a picture to mark`);
  const targets = e.answer.targets;
  const ids = targets.map((t) => t.id);
  for (const d of new Set(ids.filter((x, i) => ids.indexOf(x) !== i))) issues.push(`${at}.answer.targets: the id "${d}" is used twice`);
  targets.forEach((t, i) => {
    const s = t.shape;
    const fits = s.kind === 'circle' ? s.cx - s.r >= 0 && s.cx + s.r <= CANVAS_WIDTH && s.cy - s.r >= 0 && s.cy + s.r <= height : s.x + s.w <= CANVAS_WIDTH && s.y + s.h <= height;
    if (!fits) issues.push(`${at}.answer.targets.${t.id}: the region must lie inside the drawing surface (${CANVAS_WIDTH} by ${height})`);
    // One mark must never count for two targets, or a single tap could answer a "mark both" question.
    targets.slice(i + 1).forEach((other) => {
      if (regionsCollide(s, other.shape)) issues.push(`${at}.answer.targets: "${t.id}" and "${other.id}" overlap or nearly touch; keep the regions at least 25 units apart, so that no mark can fall in both`);
    });
  });
  // The whole surface as a target would make every mark right.
  const area = targets.reduce((sum, t) => sum + (t.shape.kind === 'circle' ? Math.PI * t.shape.r ** 2 : t.shape.w * t.shape.h), 0);
  if (area > CANVAS_WIDTH * height * 0.5) issues.push(`${at}.answer.targets: the regions cover more than half of the surface, so almost any mark would be right`);
}

/** What the reviewer is told code already checked (prompt 11, `tool_results`). */
export const MEDIA_CHECKS_SUMMARY =
  'every draw_canvas and upload_critique exercise has the rubric its grading needs; a picture to draw on holds shapes and text only and lines up with the surface; mark regions lie inside the surface, are far enough apart that no mark can fall in two, and do not cover most of it. Not checked by code: whether the regions sit on the right part of the picture, and whether a rubric can be judged from an image';
