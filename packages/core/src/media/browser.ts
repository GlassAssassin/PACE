// The part of the picture add-on a browser may load: capturing strokes, drawing them, and the
// quick checks made on a file before it is sent. No database and no Node modules. The web app
// imports it as `@pace/core/canvas`. The regions a right answer marks are never sent to a browser
// before the answer is revealed, so the marking rule itself is not exported here.
export * from './strokes';
export * from './outline';
export { IMAGE_MIME, MAX_UPLOAD_BYTES, sniffImage, UPLOAD_REFUSALS, type UploadRefusal } from './image';
export type { MarkShape, MarkTarget, MediaPublic, MediaResponse, MediaReveal } from './schema';
