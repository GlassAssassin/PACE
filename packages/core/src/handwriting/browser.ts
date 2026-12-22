// The part of stroke-order practice a browser may load: the geometry of a stroke, the check itself,
// and its wording. No database, no files and no Node modules. The web app imports it as
// `@pace/core/handwriting`. The stroke data reaches the browser inside the lesson's own view, and
// only when the rules allow: while practicing, or once a check from memory has been graded.
export * from './data';
export * from './match';
export * from './words';
export type { StrokeCandidate, StrokeCharPublic, StrokeCharResponse, StrokePick, StrokePublic, StrokeResponse } from './schema';
export type { StrokeReveal } from './judge';
