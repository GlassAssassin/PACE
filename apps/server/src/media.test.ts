// Pictures through the real routes (spec/10 §10.7 to §10.9; spec/12 §12.3): what an upload is
// decided to be, what is kept of it, who may see it, when it goes, how a drawing and a picture are
// graded, and that an answer nobody could measure never counts against the learner.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import sharp from 'sharp';
import { MockAdapter } from '@pace/ai';
import {
  MAX_UPLOAD_BYTES,
  mediaFile,
  resolvePaths,
  SKIPPED_MEDIA,
  UNGRADABLE_MEDIA,
  type CallDetailDto,
  type DrawExercise,
  type LessonAction,
  type LessonOutput,
  type LessonPlayDto,
  type MediaUploadDto,
  type ProfileExportDto,
  type SkillDetailDto,
  type SkillInput,
  type StepView,
  type Stroke,
} from '@pace/core';
import { aiCallLog, attempts, contentVersions, engineConfig, eq, lessons, mediaAssets, nodes, receipts, reviewCards, reviewLogs } from '@pace/db';
import { botAction, tapOn } from '../../../packages/core/src/testing';
import { createApp } from './app';
import { BackgroundError, reencodeUpload, renderDrawing, STORE_MAX_BYTES, STORE_MAX_SIDE, sweepMedia } from './media';
import { readCallBody, createServices, type Services } from './services';

const PORT = 5317;
const DAY = 86_400_000;
const EPOCH = Date.UTC(2026, 10, 2, 9);
const PROMPTS = fileURLToPath(new URL('../../../runtime-prompts', import.meta.url));
let services: Services;
let mock: MockAdapter;
let app: Hono;
let profileId: string;

type LooseResponse = Omit<Response, 'json'> & { json(): Promise<any> };
const call = (path: string, init: RequestInit = {}, as: string | null = profileId): Promise<LooseResponse> => {
  const headers = new Headers(init.headers);
  headers.set('host', `127.0.0.1:${PORT}`);
  headers.set('x-pace-token', services.token);
  if (as) headers.set('x-pace-profile', as);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  return Promise.resolve(app.request(`http://127.0.0.1:${PORT}${path}`, { ...init, headers })) as Promise<LooseResponse>;
};
const post = (path: string, body: unknown = {}, as: string | null = profileId) => call(path, { method: 'POST', body: JSON.stringify(body) }, as);
const settled = async (id: string, as = profileId): Promise<SkillDetailDto> => {
  await services.jobs.idle();
  return (await call(`/api/skills/${id}`, {}, as)).json();
};
/** A Demo course whose name asks for picture exercises. Its first lesson holds one idea and one term. */
async function course(as = profileId): Promise<SkillDetailDto> {
  const input: SkillInput = { requestText: 'Drawing diagrams', goal: '', targetLevel: null, deadline: null, dailyMinutes: 30, daysPerWeek: 5, equipmentReported: '', priorExperience: '' };
  const created: SkillDetailDto = await (await post('/api/skills', input, as)).json();
  await settled(created.id, as);
  await post(`/api/skills/${created.id}/confirm`, {}, as);
  await settled(created.id, as);
  await post(`/api/skills/${created.id}/outline/approve`, {}, as);
  return settled(created.id, as);
}
const act = (lessonId: string, action: LessonAction, as = profileId): Promise<LooseResponse> => post(`/api/lessons/${lessonId}/act`, { action }, as);
const current = (dto: LessonPlayDto): StepView => dto.view!.steps.at(-1)!;
const bodyOf = (lessonId: string): LessonOutput => {
  const lesson = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
  return services.db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!.body as LessonOutput;
};
/** Plays with the scripted learner until `stop` says so or the lesson ends. */
async function play(lessonId: string, dto: LessonPlayDto, stop: (v: StepView) => boolean = () => false, as = profileId): Promise<LessonPlayDto> {
  const body = bodyOf(lessonId);
  for (let i = 0; i < 400 && !dto.view!.completed && !stop(current(dto)); i++) {
    const res = await act(lessonId, botAction(current(dto), body), as);
    if (res.status !== 200) throw new Error(`${current(dto).type}: ${(await res.json()).error}`);
    dto = await res.json();
  }
  return dto;
}
const start = async (lessonId: string, as = profileId): Promise<LessonPlayDto> => (await post(`/api/lessons/${lessonId}/start`, {}, as)).json();
/** The first lesson of a picture course, started. */
async function lesson(as = profileId): Promise<{ skill: SkillDetailDto; lessonId: string; dto: LessonPlayDto; body: LessonOutput }> {
  const skill = await course(as);
  const lessonId = skill.lessons[0]!.id;
  return { skill, lessonId, dto: await start(lessonId, as), body: bodyOf(lessonId) };
}
const media = (v: StepView) => (v.type === 'exercise' || v.type === 'verify' ? v.exercise.media : undefined);
const practice = (kind: 'mark' | 'sketch' | 'upload') => (v: StepView) => v.type === 'exercise' && (kind === 'upload' ? media(v)?.kind === 'upload' : media(v)?.kind === 'draw' && (media(v) as { mode: string }).mode === kind);
const verify = (kind: 'mark' | 'sketch' | 'upload') => (v: StepView) => v.type === 'verify' && v.phase === 'answer' && (kind === 'upload' ? media(v)?.kind === 'upload' : media(v)?.kind === 'draw' && (media(v) as { mode: string }).mode === kind);
const exerciseId = (v: StepView): string => (v.type === 'exercise' || v.type === 'verify' ? v.exercise.id : '');

const upload = (lessonId: string, itemId: string, bytes: Uint8Array, as = profileId, type = 'application/octet-stream'): Promise<LooseResponse> =>
  call(`/api/media/uploads?lesson=${lessonId}&item=${itemId}`, { method: 'POST', body: bytes as unknown as RequestInit['body'], headers: { 'content-type': type } }, as);
const picture = (width: number, height: number, format: 'png' | 'jpeg' | 'webp' = 'png'): Promise<Buffer> =>
  sharp({ create: { width, height, channels: 3, background: '#3366cc' } })
    [format]()
    .toBuffer();
const fileOf = (id: string): string => mediaFile(services.paths.uploads, services.db.select().from(mediaAssets).where(eq(mediaAssets.id, id)).get()!)!;
const rows = () => services.db.select().from(mediaAssets).all();
/** Uploads only: by the time a later step is reached, the scripted learner's earlier drawings have images of their own. */
const uploads = () => rows().filter((r) => r.kind === 'upload');
const calls = (task?: string) => services.db.select().from(aiCallLog).all().filter((c) => !task || c.taskId === task);
const receiptsOf = (itemId: string) => services.db.select().from(receipts).where(eq(receipts.itemId, itemId)).all();
const line = (y: number, t: number): Stroke => ({ device: 'mouse', points: [[120, y, t, 0.5], [500, y + 60, t + 150, 0.5], [880, y, t + 300, 0.5]] });
const sketch = (n = 2) => ({ type: 'draw_canvas' as const, strokes: Array.from({ length: n }, (_, i) => line(120 + i * 150, i * 800)) });

/** One PNG chunk: length, name, data, checksum. */
const chunk = (name: string, data: Buffer): Buffer => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(name, 4, 'latin1');
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, sum]);
};
/** A real, valid PNG of one color that is `width` by `height` and a few kilobytes long: a decompression bomb. */
function bomb(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([1, 0, 0, 0, 0], 8); // one bit a pixel, gray
  const rowBytes = 1 + Math.ceil(width / 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.alloc(rowBytes * height), { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

beforeEach(async () => {
  mock = new MockAdapter();
  services = createServices({ paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-media-'))), promptsDir: PROMPTS, version: 'test', dbFile: ':memory:', mock, token: 'test-token' });
  services.db.update(engineConfig).set({ adapter: 'mock', dailyCallCap: 2000 }).where(eq(engineConfig.id, 'default')).run();
  services.now = () => EPOCH + services.clock.offsetMs;
  app = createApp({ launchSecret: null, services, port: PORT });
  profileId = '';
  profileId = (await (await post('/api/profiles', { displayName: 'Ada', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).json()).id;
});
afterEach(() => services.close());

describe('what an upload is, and what is kept of it', () => {
  it('re-encodes a PNG, a JPEG and a WebP from their pixels, and keeps each as what it is', async () => {
    for (const format of ['png', 'jpeg', 'webp'] as const) {
      const out = await reencodeUpload(await picture(320, 200, format));
      if (!out.ok) throw new Error(out.refusal);
      expect([out.type, out.width, out.height]).toEqual([format, 320, 200]);
      expect((await sharp(out.data).metadata()).format).toBe(format);
    }
  });

  it('leaves behind everything that is not pixels: where and when a photo was taken, who took it, comments, color profiles', async () => {
    const original = await sharp({ create: { width: 240, height: 160, channels: 3, background: '#aa5522' } })
      .withExif({ IFD0: { Artist: 'Secret Person', Copyright: 'Private Family Archive', Make: 'TellTaleCam' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 2640/100', GPSLongitudeRef: 'W', GPSLongitude: '0/1 7/1 3960/100' } })
      .withIccProfile('p3')
      .jpeg()
      .toBuffer();
    const before = await sharp(original).metadata();
    expect(before.exif).toBeDefined();
    expect(before.icc).toBeDefined();
    expect(original.includes('Secret Person')).toBe(true);

    const out = await reencodeUpload(original);
    if (!out.ok) throw new Error(out.refusal);
    const after = await sharp(out.data).metadata();
    expect([after.exif, after.icc, after.xmp, after.iptc]).toEqual([undefined, undefined, undefined, undefined]);
    for (const secret of ['Secret Person', 'Private Family Archive', 'TellTaleCam', 'Exif', 'GPS']) expect(out.data.includes(secret), secret).toBe(false);
    expect([out.width, out.height]).toEqual([240, 160]);
  });

  it('turns a photo the right way up before its orientation tag is dropped', async () => {
    // A phone held upright stores a sideways picture and a tag that says "turn me". Without the tag it would lie on its side.
    const sideways = await sharp({ create: { width: 400, height: 200, channels: 3, background: '#225588' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    expect((await sharp(sideways).metadata()).orientation).toBe(6);
    const out = await reencodeUpload(sideways);
    if (!out.ok) throw new Error(out.refusal);
    expect([out.width, out.height]).toEqual([200, 400]);
    expect((await sharp(out.data).metadata()).orientation).toBeUndefined();
  });

  it('drops text hidden in a PNG and anything stuck on after its end', async () => {
    const clean = await picture(64, 64, 'png');
    const hiddenText = chunk('tEXt', Buffer.from('Comment\0the password is hunter2', 'latin1'));
    const tail = Buffer.from('PK\u0003\u0004 a zip archive glued on <script>alert("x")</script>', 'latin1');
    // The text chunk goes right after the header chunk (8 bytes of signature, 25 of header); the tail after the end.
    const laced = Buffer.concat([clean.subarray(0, 33), hiddenText, clean.subarray(33), tail]);
    expect((await sharp(laced).metadata()).width).toBe(64);
    const out = await reencodeUpload(laced);
    if (!out.ok) throw new Error(out.refusal);
    for (const secret of ['hunter2', 'tEXt', 'PK\u0003\u0004', '<script>']) expect(out.data.includes(Buffer.from(secret, 'latin1')), secret).toBe(false);
    expect(out.data.subarray(-8).toString('latin1')).toContain('IEND');
  });

  it('keeps only the first picture of an animated file', async () => {
    const frame = (color: string) => sharp({ create: { width: 40, height: 40, channels: 3, background: color } }).png().toBuffer();
    const animated = await sharp([await frame('#ff0000'), await frame('#00ff00'), await frame('#0000ff')], { join: { animated: true } }).webp().toBuffer();
    expect((await sharp(animated).metadata()).pages).toBe(3);
    const out = await reencodeUpload(animated);
    if (!out.ok) throw new Error(out.refusal);
    expect((await sharp(out.data, { animated: true }).metadata()).pages ?? 1).toBe(1);
  });

  it('makes a very large picture smaller, and never stores more than it can send', async () => {
    const big = await sharp({ create: { width: 5000, height: 3000, channels: 3, background: '#778899' } }).jpeg().toBuffer();
    const out = await reencodeUpload(big);
    if (!out.ok) throw new Error(out.refusal);
    expect([out.width, out.height]).toEqual([STORE_MAX_SIDE, 1200]);
    // Noise does not compress: as a PNG this is far over the limit, so it is kept as a JPEG instead.
    const noise = await sharp(randomBytes(1600 * 1600 * 3), { raw: { width: 1600, height: 1600, channels: 3 } }).png().toBuffer();
    expect(noise.byteLength).toBeGreaterThan(STORE_MAX_BYTES);
    const kept = await reencodeUpload(noise);
    if (!kept.ok) throw new Error(kept.refusal);
    expect(kept.type).toBe('jpeg');
    expect(kept.data.byteLength).toBeLessThanOrEqual(STORE_MAX_BYTES);
  });

  it('refuses a file that is not a picture, whatever it says it is', async () => {
    const refusal = async (bytes: Uint8Array) => {
      const out = await reencodeUpload(bytes);
      return out.ok ? 'accepted' : out.refusal;
    };
    expect(await refusal(Buffer.from('I am a text file called holiday.png'))).toBe('not_an_image');
    expect(await refusal(await sharp({ create: { width: 10, height: 10, channels: 3, background: '#000' } }).gif().toBuffer())).toBe('not_an_image');
    expect(await refusal(await sharp({ create: { width: 10, height: 10, channels: 3, background: '#000' } }).tiff().toBuffer())).toBe('not_an_image');
    expect(await refusal(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><circle r="5"/></svg>'))).toBe('svg');
    expect(await refusal(new Uint8Array(0))).toBe('empty');
  });

  it('refuses a file that lies: the first bytes of a picture, and something else behind them', async () => {
    const png = await picture(50, 50, 'png');
    // A real PNG header and nothing a decoder can use after it.
    const fake = Buffer.concat([png.subarray(0, 33), Buffer.from('MZ\u0090\u0000 this is really a program '.repeat(40), 'latin1')]);
    expect(await reencodeUpload(fake)).toEqual({ ok: false, refusal: 'damaged' });
    // A real JPEG cut off half way.
    const jpeg = await picture(300, 300, 'jpeg');
    expect(await reencodeUpload(jpeg.subarray(0, Math.floor(jpeg.byteLength / 2)))).toEqual({ ok: false, refusal: 'damaged' });
  });

  it('refuses a small file that would unpack into an enormous picture, by its pixel count, without unpacking it', async () => {
    const file = bomb(20_000, 20_000);
    // 400 megapixels in well under a megabyte, and a valid PNG that a careless decoder would happily open.
    expect(file.byteLength).toBeLessThan(1024 * 1024);
    const began = Date.now();
    expect(await reencodeUpload(file)).toEqual({ ok: false, refusal: 'too_many_pixels' });
    expect(Date.now() - began).toBeLessThan(1000);
    // The same picture at a size the app does take is opened and stored, so the refusal above was the count and not the file.
    expect((await reencodeUpload(bomb(800, 600))).ok).toBe(true);
  });
});

describe('uploading through the app', () => {
  it('takes a good picture for an upload question, keeps a re-encoded copy in the profile’s own folder, and serves it back', async () => {
    const { lessonId, body } = await lesson();
    const item = body.exercises.find((e) => e.type === 'upload_critique')!.id;
    const original = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#cc8844' } }).withExif({ IFD0: { Artist: 'Secret Person' } }).jpeg().toBuffer();
    // The name and type the browser claims are not looked at: this JPEG is sent as "image/png".
    const res = await upload(lessonId, item, original, profileId, 'image/png');
    expect(res.status).toBe(201);
    const dto: MediaUploadDto = await res.json();
    expect(dto).toMatchObject({ mime: 'image/jpeg', width: 640, height: 480 });

    const [row] = rows();
    expect(row).toMatchObject({ id: dto.id, profileId, lessonId, itemId: item, attemptId: null, kind: 'upload', source: 'upload', mime: 'image/jpeg', keep: true });
    const file = fileOf(dto.id);
    expect(file).toBe(join(services.paths.uploads, profileId, `${dto.id}.jpg`));
    const stored = readFileSync(file);
    expect(stored.equals(original)).toBe(false);
    expect(stored.includes('Secret Person')).toBe(false);
    expect(stored.byteLength).toBe(dto.bytes);

    const got = await call(`/api/media/${dto.id}`);
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toBe('image/jpeg');
    expect(got.headers.get('x-content-type-options')).toBe('nosniff');
    expect(got.headers.get('cache-control')).toBe('private, no-store');
    expect(got.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(Buffer.from(await (got as unknown as Response).arrayBuffer()).equals(stored)).toBe(true);
  });

  it('says what was wrong with a bad file and what to do, and stores nothing', async () => {
    const { lessonId, body } = await lesson();
    const item = body.exercises.find((e) => e.type === 'upload_critique')!.id;
    const tried = async (bytes: Uint8Array) => {
      const res = await upload(lessonId, item, bytes);
      return [res.status, (await res.json()).code];
    };
    expect(await tried(Buffer.from('just some text pretending to be picture.png'))).toEqual([415, 'not_an_image']);
    expect(await tried(Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>'))).toEqual([415, 'svg']);
    expect(await tried(bomb(20_000, 20_000))).toEqual([422, 'too_many_pixels']);
    expect(await tried(Buffer.concat([(await picture(30, 30)).subarray(0, 33), Buffer.alloc(500, 7)]))).toEqual([422, 'damaged']);
    expect(await tried(new Uint8Array(0))).toEqual([422, 'empty']);
    const svg = await upload(lessonId, item, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
    expect(await svg.json()).toEqual({ error: 'SVG files can’t be uploaded.', fix: 'Export it as a PNG, or take a screenshot, and upload that.', code: 'svg' });
    expect(rows()).toHaveLength(0);
    expect(existsSync(join(services.paths.uploads, profileId))).toBe(false);
  });

  it('refuses a file over 15 MB before reading what it is', async () => {
    const { lessonId, body } = await lesson();
    const item = body.exercises.find((e) => e.type === 'upload_critique')!.id;
    const big = Buffer.alloc(MAX_UPLOAD_BYTES + 1);
    (await picture(10, 10)).copy(big);
    const res = await upload(lessonId, item, big);
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: 'That file is too large. The limit is 15 MB.', code: 'too_large' });
    expect(rows()).toHaveLength(0);
    // Other requests keep their own, smaller limit.
    const other = await call('/api/profiles', { method: 'POST', body: JSON.stringify({ displayName: 'x'.repeat(2 * 1024 * 1024) }) });
    expect(other.status).toBe(413);
  });

  it('takes a picture only for an upload question of a lesson this profile is taking', async () => {
    const { lessonId, body } = await lesson();
    const item = body.exercises.find((e) => e.type === 'upload_critique')!.id;
    const drawing = body.exercises.find((e) => e.type === 'draw_canvas')!.id;
    const png = await picture(100, 100);
    expect((await upload(lessonId, drawing, png)).status).toBe(400);
    expect((await upload(lessonId, 'nope', png)).status).toBe(400);
    expect((await upload('01JD8QZX7M3N5P6R7S8T9V0WXY', item, png)).status).toBe(404);
    const other: string = (await (await post('/api/profiles', { displayName: 'Bo', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).json()).id;
    expect((await upload(lessonId, item, png, other)).status).toBe(404);
    expect((await upload(lessonId, item, png, '')).status).toBe(404);
    expect(rows()).toHaveLength(0);
  });

  it('serves a picture to the profile that owns it and to nobody else', async () => {
    const { lessonId, body } = await lesson();
    const item = body.exercises.find((e) => e.type === 'upload_critique')!.id;
    const { id }: MediaUploadDto = await (await upload(lessonId, item, await picture(100, 100))).json();
    const other: string = (await (await post('/api/profiles', { displayName: 'Bo', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).json()).id;
    expect((await call(`/api/media/${id}`)).status).toBe(200);
    expect((await call(`/api/media/${id}`, {}, other)).status).toBe(404);
    expect((await call(`/api/media/${id}`, {}, null)).status).toBe(404);
    expect((await call(`/api/media/${id}`, { method: 'DELETE' }, other)).status).toBe(404);
    // Without the session token nothing is served at all.
    const bare = await app.request(`http://127.0.0.1:${PORT}/api/media/${id}`, { headers: { host: `127.0.0.1:${PORT}`, 'x-pace-profile': profileId } });
    expect(bare.status).toBe(401);
    // An id is an id: nothing that looks like a path gets as far as the disk.
    for (const bad of ['..%2F..%2Fpace.db', 'logs', `${id}.jpg`, '%2e%2e']) expect((await call(`/api/media/${bad}`)).status, bad).toBe(404);
    expect(existsSync(fileOf(id))).toBe(true);
  });

  it('replaces a picture that was not handed in, lets it be taken back, and keeps one that is part of an answer', async () => {
    const { lessonId, dto } = await lesson();
    const at = await play(lessonId, dto, practice('upload'));
    const item = exerciseId(current(at));
    const first: MediaUploadDto = await (await upload(lessonId, item, await picture(300, 300))).json();
    const firstFile = fileOf(first.id);
    const second: MediaUploadDto = await (await upload(lessonId, item, await picture(320, 320))).json();
    expect(uploads().map((r) => r.id)).toEqual([second.id]);
    expect(existsSync(firstFile)).toBe(false);

    expect((await call(`/api/media/${second.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(uploads()).toHaveLength(0);

    const third: MediaUploadDto = await (await upload(lessonId, item, await picture(340, 340))).json();
    const answered = await act(lessonId, { type: 'answer', response: { type: 'upload_critique', image_id: third.id } });
    expect(answered.status).toBe(200);
    const [kept] = uploads();
    expect(kept!.attemptId).toBe(services.db.select().from(attempts).all().find((a) => a.itemId === item)!.id);
    expect((await call(`/api/media/${third.id}`, { method: 'DELETE' })).status).toBe(409);
    // A new upload for the same question no longer replaces it.
    await upload(lessonId, item, await picture(360, 360));
    expect(uploads()).toHaveLength(2);
    expect(existsSync(fileOf(third.id))).toBe(true);
  });
});

describe('deleting', () => {
  it('removes a profile’s pictures with the profile: rows and files', async () => {
    const { lessonId, dto, body } = await lesson();
    const item = body.exercises.find((e) => e.type === 'upload_critique')!.id;
    const kept: MediaUploadDto = await (await upload(lessonId, item, await picture(200, 200))).json();
    // A drawing that was graded as an image has a picture of its own.
    const at = await play(lessonId, dto, practice('sketch'));
    await act(lessonId, { type: 'answer', response: sketch() });
    expect(rows().map((r) => r.kind).sort()).toEqual(['drawing', 'upload']);
    const folder = join(services.paths.uploads, profileId);
    expect(readdirSync(folder)).toHaveLength(2);
    expect(current(at).type).toBe('exercise');

    // Another profile's pictures are not touched.
    const other: string = (await (await post('/api/profiles', { displayName: 'Bo', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).json()).id;
    const theirs = await lesson(other);
    const theirItem = theirs.body.exercises.find((e) => e.type === 'upload_critique')!.id;
    const theirPicture: MediaUploadDto = await (await upload(theirs.lessonId, theirItem, await picture(210, 210), other)).json();

    expect((await call(`/api/profiles/${profileId}`, { method: 'DELETE' })).status).toBe(200);
    expect(rows().map((r) => r.id)).toEqual([theirPicture.id]);
    expect(existsSync(folder)).toBe(false);
    expect(existsSync(fileOf(theirPicture.id))).toBe(true);
    expect((await call(`/api/media/${kept.id}`, {}, other)).status).toBe(404);
  });

  it('removes a skill’s pictures with the skill, and clears files that nothing refers to', async () => {
    const { skill, lessonId, body } = await lesson();
    const item = body.exercises.find((e) => e.type === 'upload_critique')!.id;
    const { id }: MediaUploadDto = await (await upload(lessonId, item, await picture(200, 200))).json();
    const file = fileOf(id);
    expect((await call(`/api/skills/${skill.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(rows()).toHaveLength(0);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(join(services.paths.uploads, profileId))).toBe(false);
  });

  it('clears an upload that never became part of an answer after a day, and leaves the rest', async () => {
    const { lessonId, dto } = await lesson();
    const at = await play(lessonId, dto, practice('upload'));
    const item = exerciseId(current(at));
    const used: MediaUploadDto = await (await upload(lessonId, item, await picture(300, 300))).json();
    await act(lessonId, { type: 'answer', response: { type: 'upload_critique', image_id: used.id } });
    const unused: MediaUploadDto = await (await upload(lessonId, item, await picture(310, 310))).json();
    const stray = join(services.paths.uploads, profileId, '01JD8QZX7M3N5P6R7S8T9V0WXY.png');
    writeFileSync(stray, await picture(5, 5));

    expect(sweepMedia(services)).toBe(1);
    expect(existsSync(stray)).toBe(false);
    expect(uploads().map((r) => r.id).sort()).toEqual([used.id, unused.id].sort());
    services.clock.offsetMs += 1.1 * DAY;
    expect(sweepMedia(services)).toBe(1);
    expect(uploads().map((r) => r.id)).toEqual([used.id]);
    expect(existsSync(fileOf(used.id))).toBe(true);
  });
});

describe('a picture course in Demo mode', () => {
  it('publishes a lesson with a picture to mark, a drawing and an upload, after the same checks and review as any lesson', async () => {
    const skill = await course();
    expect(skill.lessons[0]!.status).toBe('ready');
    const body = bodyOf(skill.lessons[0]!.id);
    expect(body.exercises.map((e) => e.type)).toEqual(['mcq', 'draw_canvas', 'draw_canvas', 'free_recall', 'draw_canvas', 'draw_canvas', 'short_answer', 'upload_critique', 'free_recall', 'upload_critique']);
    const row = services.db.select().from(lessons).where(eq(lessons.id, skill.lessons[0]!.id)).get()!;
    const version = services.db.select().from(contentVersions).where(eq(contentVersions.id, row.currentVersionId!)).get()!;
    expect(version.status).toBe('published');
    // A blind solver that answers in text is not sent a question whose answer is a picture.
    const solved = version.verification!.solve!.comparison.map((c) => c.item_id);
    for (const e of body.exercises) expect(solved.includes(e.id), e.id).toBe(e.type !== 'draw_canvas' && e.type !== 'upload_critique');
    // The builder was told about both types, with their rules and examples.
    const build = mock.requests.find((r) => r.taskId === 'lesson.build')!;
    expect(JSON.parse(build.inputJson).media_catalog.map((e: { type: string }) => e.type)).toEqual(['draw_canvas', 'upload_critique']);
    // A plain skill is unchanged.
    const plain: SkillDetailDto = await (await post('/api/skills', { requestText: 'Percentages', goal: '', targetLevel: null, deadline: null, dailyMinutes: 30, daysPerWeek: 5, equipmentReported: '', priorExperience: '' })).json();
    await settled(plain.id);
    await post(`/api/skills/${plain.id}/confirm`);
    await settled(plain.id);
    await post(`/api/skills/${plain.id}/outline/approve`);
    const plainBody = bodyOf((await settled(plain.id)).lessons[0]!.id);
    expect(plainBody.exercises.some((e) => e.type === 'draw_canvas' || e.type === 'upload_critique')).toBe(false);
  });

  it('sends the browser the picture to mark and never where the answer is, until the answer is shown', async () => {
    const { lessonId, dto, body } = await lesson();
    let at = await play(lessonId, dto, practice('mark'));
    let step = current(at);
    if (step.type !== 'exercise') throw new Error('expected a practice question');
    expect(step.exercise.media).toMatchObject({ kind: 'draw', mode: 'mark', height: 600, marks_wanted: 1 });
    expect(step).toMatchObject({ answer_md: null, explanation_md: null, media_reveal: null });
    const hidden = ['targets', '"cx"', '"cy"', 'bottom of the U'];
    for (const secret of hidden) expect(JSON.stringify(at), secret).not.toContain(secret);

    // A wrong mark: told how many, not where. Nothing of the key leaves the server.
    const before = calls().length;
    at = await (await act(lessonId, { type: 'answer', response: { type: 'draw_canvas', strokes: [{ device: 'touch', points: [[150, 100, 0, 0.5]] }] } })).json();
    step = current(at);
    if (step.type !== 'exercise') throw new Error('expected a practice question');
    expect(step.attempts.at(-1)).toMatchObject({ correct: false, grade: 'lapsed', note: 'That mark is not in the right place.' });
    for (const secret of hidden) expect(JSON.stringify(at), secret).not.toContain(secret);

    // The right mark, made with the keyboard: code decides, at once, with no AI call and no receipt.
    const asked = step.exercise.id;
    const e = body.exercises.find((x) => x.id === asked) as DrawExercise;
    const target = e.answer.kind === 'mark' ? e.answer.targets[0]! : null;
    at = await (await act(lessonId, { type: 'answer', response: { type: 'draw_canvas', strokes: [{ ...tapOn(target!.shape), device: 'keyboard' }] } })).json();
    step = current(at);
    if (step.type !== 'exercise') throw new Error('expected a practice question');
    expect(step.attempts.at(-1)).toMatchObject({ correct: true, grade: 'recalled', score: 1, note: 'Your mark is in the right place.' });
    expect(step.media_reveal).toEqual({ targets: [target] });
    expect(step.answer_md).toContain('bottom of the U');
    expect(calls().length).toBe(before);
    expect(receiptsOf(step.exercise.id)).toHaveLength(0);
    expect(rows()).toHaveLength(0);
  });

  it('judges a drawing from an image made of its strokes: the image goes to the grader, and the log keeps a reference to it', async () => {
    const { lessonId, dto } = await lesson();
    let at = await play(lessonId, dto, practice('sketch'));
    const item = exerciseId(current(at));
    at = await (await act(lessonId, { type: 'answer', response: sketch() })).json();
    const step = current(at);
    if (step.type !== 'exercise') throw new Error('expected a practice question');
    expect(step.attempts.at(-1)).toMatchObject({ correct: true, grade: 'recalled' });
    expect(step.attempts.at(-1)!.feedbackLine).toContain('The sample grader does not look at the picture');

    // The drawing is stored as its strokes in the answer, and as an image because it had to be judged.
    const attempt = services.db.select().from(attempts).all().find((a) => a.itemId === item)!;
    expect((attempt.response as { strokes: Stroke[] }).strokes).toEqual(sketch().strokes);
    const [image] = rows();
    expect(image).toMatchObject({ kind: 'drawing', source: 'canvas', attemptId: attempt.id, mime: 'image/png', width: 1000, height: 600, profileId });
    const stored = readFileSync(fileOf(image!.id));
    const meta = await sharp(stored).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['png', 1000, 600]);
    // Ink on white: the corner is paper, and somewhere along the first stroke there is ink.
    const { data, info } = await sharp(stored).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
    expect(pixel(5, 5)).toEqual([255, 255, 255]);
    // The first stroke runs from (120, 120) through (500, 180): somewhere down the middle column near there, there is ink.
    const darkest = Math.min(...Array.from({ length: 120 }, (_, i) => Math.max(...pixel(500, 110 + i))));
    expect(darkest).toBeLessThan(80);

    // One call to the image grader, with exactly that file.
    const request = mock.requests.filter((r) => r.taskId === 'answer.grade_image');
    expect(request).toHaveLength(1);
    expect(request[0]!.images).toHaveLength(1);
    expect(request[0]!.images![0]).toMatchObject({ mediaId: image!.id, mime: 'image/png' });
    expect(Buffer.from(request[0]!.images![0]!.data).equals(stored)).toBe(true);
    const input = JSON.parse(request[0]!.inputJson);
    expect(input.items[0].image).toEqual({ media_id: image!.id, mime: 'image/png', width: 1000, height: 600, made_with: 'canvas' });
    expect(input.items[0].tool_results[0]).toMatchObject({ tool: 'canvas', strokes: 2, points: 6 });
    // Blind, as ever: the question, the rubric and what a right answer shows. No lesson text, hints or regions.
    expect(Object.keys(input.items[0].item).sort()).toEqual(['answer_key', 'claim', 'node_kind', 'prompt_md', 'rubric', 'type']);
    expect(request[0]!.inputJson).not.toContain('Read the question again');

    // "What was sent" lists the picture by reference. The bytes are never written into the log.
    const logged = calls('answer.grade_image')[0]!;
    const body = readCallBody(services.paths.callLogs, logged.requestRef) as { images: { media_id: string; mime: string; bytes: number; sha256: string }[] };
    expect(body.images).toEqual([{ media_id: image!.id, mime: 'image/png', bytes: stored.byteLength, sha256: image!.sha256 }]);
    const raw = readFileSync(join(services.paths.callLogs, `${logged.requestRef}.json`), 'utf8');
    expect(raw).not.toContain(stored.toString('base64').slice(0, 60));
    expect(raw.length).toBeLessThan(40_000);
    const detail: CallDetailDto = await (await call(`/api/calls/${logged.id}`)).json();
    expect(detail.images).toEqual([{ id: image!.id, mime: 'image/png', bytes: stored.byteLength, width: 1000, height: 600, available: true }]);
    // The owner can open it there; another profile cannot see the call or the picture.
    expect((await call(`/api/media/${image!.id}`)).status).toBe(200);
    const other: string = (await (await post('/api/profiles', { displayName: 'Bo', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).json()).id;
    expect((await call(`/api/calls/${logged.id}`, {}, other)).status).toBe(404);
  });

  it('draws the exercise’s own picture under the strokes, and refuses to make an image without it', async () => {
    const { body } = await lesson();
    const e = body.exercises.find((x) => x.type === 'draw_canvas' && x.answer.kind === 'mark') as DrawExercise;
    const withCurve = await renderDrawing(e, []);
    const plain = await renderDrawing({ ...e, canvas: { ...e.canvas, background_svg: null } }, []);
    const blue = async (png: Buffer) => {
      const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      let n = 0;
      for (let i = 0; i < data.length; i += info.channels) if (data[i + 2]! > 180 && data[i]! < 90) n++;
      return n;
    };
    expect(await blue(withCurve.data)).toBeGreaterThan(500);
    expect(await blue(plain.data)).toBe(0);
    // A picture that reaches for a file, or carries a script, is never drawn. Nor is the drawing judged without it:
    // a drawing made on a picture means nothing with the picture left out.
    const hostile = e.canvas.background_svg!.replace('</svg>', '<image href="file:///C:/Windows/win.ini" width="1000" height="600"/><script>x</script></svg>');
    await expect(renderDrawing({ ...e, canvas: { ...e.canvas, background_svg: hostile } }, [])).rejects.toBeInstanceOf(BackgroundError);
    // One that passes the text checks and still will not draw (it is not well-formed) is refused the same way.
    const broken = e.canvas.background_svg!.replace('</svg>', '<g><rect width="5" height="5"></svg>');
    await expect(renderDrawing({ ...e, canvas: { ...e.canvas, background_svg: broken } }, [])).rejects.toBeInstanceOf(BackgroundError);
    // One that declares an enormous size of its own is refused before it is drawn.
    const enormous = e.canvas.background_svg!.replace('<svg ', '<svg width="20000" height="12000" ');
    await expect(renderDrawing({ ...e, canvas: { ...e.canvas, background_svg: enormous } }, [])).rejects.toBeInstanceOf(BackgroundError);
  });

  it('judges an uploaded picture as an image, and words given in its place as words', async () => {
    const { lessonId, dto } = await lesson();
    let at = await play(lessonId, dto, practice('upload'));
    const item = exerciseId(current(at));
    const first = current(at);
    if (first.type !== 'exercise') throw new Error('expected a practice question');
    expect(first.exercise.media).toMatchObject({ kind: 'upload', deliverable: 'A photo or screenshot of your bar chart' });

    // A small picture: the sample grader calls it partly there.
    const small: MediaUploadDto = await (await upload(lessonId, item, await picture(120, 90))).json();
    at = await (await act(lessonId, { type: 'answer', response: { type: 'upload_critique', image_id: small.id } })).json();
    let step = current(at);
    if (step.type !== 'exercise') throw new Error('expected a practice question');
    expect(step.attempts.at(-1)).toMatchObject({ correct: false, grade: 'partial' });
    const sent = mock.requests.filter((r) => r.taskId === 'answer.grade_image').at(-1)!;
    expect(sent.images![0]).toMatchObject({ mediaId: small.id, mime: 'image/png' });
    expect(Buffer.from(sent.images![0]!.data).equals(readFileSync(fileOf(small.id)))).toBe(true);
    expect(JSON.parse(sent.inputJson).items[0].image).toMatchObject({ media_id: small.id, width: 120, height: 90, made_with: 'upload' });

    // In words instead: an ordinary open answer, read by the text grader. No picture is sent.
    const imageCalls = calls('answer.grade_image').length;
    at = await (await act(lessonId, { type: 'answer', response: { type: 'upload_critique', image_id: null, text: 'three labeled bars and the plums bar is the tallest of them' } })).json();
    step = current(at);
    if (step.type !== 'exercise') throw new Error('expected a practice question');
    expect(step.attempts.at(-1)).toMatchObject({ correct: true, grade: 'recalled' });
    expect(calls('answer.grade_image').length).toBe(imageCalls);
    const text = JSON.parse(mock.requests.filter((r) => r.taskId === 'answer.grade').at(-1)!.inputJson).items[0];
    expect(text.item.type).toBe('free_response');
    expect(text.production).toBe('three labeled bars and the plums bar is the tallest of them');
    expect(text.item.prompt_md).toContain('describe the bar chart you would draw');
    expect(mock.requests.filter((r) => r.taskId === 'answer.grade').at(-1)!.images).toBeUndefined();
  });
});

describe('receipts, and answers that could not be measured', () => {
  /** Up to the check from memory that asks for a drawing: the idea already has two receipts and its review card. */
  async function atSketchCheck() {
    const made = await lesson();
    const dto = await play(made.lessonId, made.dto, verify('sketch'));
    const step = current(dto);
    if (step.type !== 'verify') throw new Error('expected a check from memory');
    return { ...made, dto, step, item: step.exercise.id, nodeKey: step.nodeKey };
  }
  const nodeState = (skillId: string, nodeKey: string) => services.db.select().from(nodes).all().find((n) => n.skillId === skillId && n.nodeKey === nodeKey)!.state;
  const cardOf = (skillId: string, nodeKey: string) => services.db.select().from(reviewCards).all().find((c) => c.skillId === skillId && c.nodeKey === nodeKey);

  it('a marked-up picture from memory gets a receipt from code, with no AI call', async () => {
    const { lessonId, dto, body } = await lesson();
    let at = await play(lessonId, dto, verify('mark'));
    const step = current(at);
    if (step.type !== 'verify') throw new Error('expected a check from memory');
    const e = body.exercises.find((x) => x.id === step.exercise.id) as DrawExercise;
    const target = e.answer.kind === 'mark' ? e.answer.targets[0]! : null;
    expect(step).toMatchObject({ assistance: 'after_grading', answer_md: null, media_reveal: null });
    // (Earlier steps on the page were answered and show their answers; the step being asked now gives nothing away.)
    expect(JSON.stringify(step)).not.toContain('"cx"');

    const before = calls().length;
    at = await (await act(lessonId, { type: 'answer', response: { type: 'draw_canvas', strokes: [tapOn(target!.shape)] } })).json();
    // Stored before anything is said about it; then how sure; then the grade.
    expect(current(at)).toMatchObject({ type: 'verify', phase: 'confidence', result: null, answer_md: null, media_reveal: null });
    at = await (await act(lessonId, { type: 'confidence', value: 90 })).json();
    const graded = current(at);
    if (graded.type !== 'verify') throw new Error('expected a check from memory');
    expect(graded).toMatchObject({ phase: 'graded', canRetry: false, media_reveal: { targets: [target] } });
    expect(graded.result).toMatchObject({ grade: 'recalled', feedbackLine: 'Your mark is in the right place.', ungradableReason: null });
    expect(calls().length).toBe(before);
    const [receipt] = receiptsOf(step.exercise.id);
    expect(receipt).toMatchObject({ kind: 'encode', grade: 'recalled', score: 1, rating: 'easy', graderIdentity: 'code', confidence: 90, production: '[A drawing: 1 stroke.]' });
    expect(receipt!.rubricNotes).toContain('1 of 1 marked, 0 stray');
    // Asking for the grade again writes nothing new.
    expect(receiptsOf(step.exercise.id)).toHaveLength(1);
  });

  it('a drawing from memory gets a receipt from the image grader, like any graded answer', async () => {
    const { lessonId, dto, item, skill, nodeKey } = await atSketchCheck();
    await act(lessonId, { type: 'answer', response: sketch() });
    const graded = current(await (await act(lessonId, { type: 'confidence', value: 50 })).json());
    if (graded.type !== 'verify') throw new Error('expected a check from memory');
    expect(graded.result).toMatchObject({ grade: 'recalled', ungradableReason: null });
    expect(graded.result!.criteria.map((c) => c.status)).toEqual(['met', 'met']);
    const [receipt] = receiptsOf(item);
    expect(receipt).toMatchObject({ kind: 'encode', grade: 'recalled', rating: 'good', confidence: 50, production: '[A drawing: 2 strokes.]' });
    expect(receipt!.graderIdentity).toMatch(/^mock:mock:/);
    expect(cardOf(skill.id, nodeKey)).toBeDefined();
    expect(dto.view!.completed).toBe(false);
  });

  it('a drawing that the engine cannot be shown is "could not be graded": no rating, no change to the review card or the idea, and another go', async () => {
    const { lessonId, item, skill, nodeKey } = await atSketchCheck();
    // The idea already has receipts from its two earlier checks, so it has a card and a state to keep.
    const cardBefore = cardOf(skill.id, nodeKey)!;
    const stateBefore = nodeState(skill.id, nodeKey);
    const logsBefore = services.db.select().from(reviewLogs).all().length;
    const callsBefore = calls().length;
    expect(cardBefore).toBeDefined();

    mock.supportsImages = false;
    await act(lessonId, { type: 'answer', response: sketch() });
    let at: LessonPlayDto = await (await act(lessonId, { type: 'confidence', value: 90 })).json();
    let step = current(at);
    if (step.type !== 'verify') throw new Error('expected a check from memory');
    expect(step).toMatchObject({ phase: 'graded', canRetry: true });
    expect(step.result).toMatchObject({ grade: 'ungradable', ungradableReason: UNGRADABLE_MEDIA.engine });
    expect(step.result!.ungradableReason).toMatch(/Answer in words instead, or skip this one\. It does not count against you\.$/);

    const [receipt] = receiptsOf(item);
    expect(receipt).toMatchObject({ kind: 'encode', grade: 'ungradable', rating: null, score: 0, graderIdentity: 'code', ungradableReason: UNGRADABLE_MEDIA.engine });
    // Nothing was sent, nothing was booked, nothing about the idea changed.
    expect(calls().length).toBe(callsBefore);
    expect(cardOf(skill.id, nodeKey)).toEqual(cardBefore);
    expect(services.db.select().from(reviewLogs).all().length).toBe(logsBefore);
    expect(nodeState(skill.id, nodeKey)).toBe(stateBefore);
    // The learner cannot move on as if it had been a miss or a pass; they may try again.
    at = await (await act(lessonId, { type: 'retry' })).json();
    step = current(at);
    expect(step).toMatchObject({ type: 'verify', phase: 'answer', result: null });

    mock.supportsImages = true;
    await act(lessonId, { type: 'answer', response: sketch() });
    step = current(await (await act(lessonId, { type: 'confidence', value: 90 })).json());
    if (step.type !== 'verify') throw new Error('expected a check from memory');
    expect(step.result).toMatchObject({ grade: 'recalled' });
    // Each try is its own answer and its own receipt; the first stays as it was.
    expect(receiptsOf(item).map((r) => [r.grade, r.rating])).toEqual([
      ['ungradable', null],
      ['recalled', 'easy'],
    ]);
  });

  it('when the grader says it cannot see the picture, that is "could not be graded" too, with its reason and no second opinion', async () => {
    const { lessonId, item, skill, nodeKey } = await atSketchCheck();
    const cardBefore = cardOf(skill.id, nodeKey)!;
    const stateBefore = nodeState(skill.id, nodeKey);
    const reason = 'The drawing is too faint to make out. Draw it again with firmer lines. It does not count against you.';
    const imageCallsBefore = calls('answer.grade_image').length;
    (mock as unknown as { fixtures: Record<string, (input: any) => unknown> }).fixtures['answer.grade_image'] = (input) => ({
      results: input.items.map((it: { sid: string }) => ({ sid: it.sid, grade: 'ungradable', criteria: [], error_class: null, misconceptions: [], rubric_notes: '', probe_gap: [], feedback_line: '', ungradable_reason: reason, measurement_caveat: null, unverified_by_execution: false, appeal_outcome: null, agrees_with_tutor: null })),
      warnings: [],
    });
    await act(lessonId, { type: 'answer', response: sketch() });
    const step = current(await (await act(lessonId, { type: 'confidence', value: 25 })).json());
    if (step.type !== 'verify') throw new Error('expected a check from memory');
    expect(step.result).toMatchObject({ grade: 'ungradable', ungradableReason: reason });
    expect(step.canRetry).toBe(true);
    // It can be tried again, so nothing about the right answer is sent yet.
    expect(step).toMatchObject({ assistance: 'after_grading', answer_md: null, explanation_md: null, media_reveal: null });
    expect(receiptsOf(item)[0]).toMatchObject({ grade: 'ungradable', rating: null, ungradableReason: reason });
    expect(receiptsOf(item)[0]!.graderIdentity).toMatch(/^mock:/);
    expect(calls('answer.grade_image')).toHaveLength(imageCallsBefore + 1);
    expect(cardOf(skill.id, nodeKey)).toEqual(cardBefore);
    expect(nodeState(skill.id, nodeKey)).toBe(stateBefore);
  });

  it('an ungradable answer without a reason is not accepted from the grader at all', async () => {
    const { lessonId, item } = await atSketchCheck();
    const imageCallsBefore = calls('answer.grade_image').length;
    (mock as unknown as { fixtures: Record<string, (input: any) => unknown> }).fixtures['answer.grade_image'] = (input) => ({
      results: input.items.map((it: { sid: string }) => ({ sid: it.sid, grade: 'ungradable', criteria: [], error_class: null, misconceptions: [], rubric_notes: '', probe_gap: [], feedback_line: '', ungradable_reason: null, measurement_caveat: null, unverified_by_execution: false, appeal_outcome: null, agrees_with_tutor: null })),
      warnings: [],
    });
    await act(lessonId, { type: 'answer', response: sketch() });
    const step = current(await (await act(lessonId, { type: 'confidence', value: 25 })).json());
    if (step.type !== 'verify') throw new Error('expected a check from memory');
    // Three tries, all refused by code; the answer is saved and can be graded again. No receipt, so nothing counts.
    expect(step).toMatchObject({ phase: 'grading', result: null });
    expect(step.gradingError).toMatch(/Your answer is saved/);
    expect(receiptsOf(item)).toHaveLength(0);
    expect(calls('answer.grade_image').slice(imageCallsBefore).map((c) => c.status)).toEqual(['invalid_output', 'invalid_output', 'invalid_output']);
  });

  it('a drawing whose picture cannot be drawn for the grader is not graded, and never judged without the picture', async () => {
    const { lessonId, item, skill, nodeKey } = await atSketchCheck();
    const cardBefore = cardOf(skill.id, nodeKey)!;
    const stateBefore = nodeState(skill.id, nodeKey);
    const imageCallsBefore = calls('answer.grade_image').length;
    // The stored lesson is changed behind the app's back (as an imported profile's could be): the drawing question
    // now has a picture to draw on that is not safe to draw.
    const row = services.db.select().from(lessons).where(eq(lessons.id, lessonId)).get()!;
    const version = services.db.select().from(contentVersions).where(eq(contentVersions.id, row.currentVersionId!)).get()!;
    const body = structuredClone(version.body) as LessonOutput;
    const e = body.exercises.find((x) => x.id === item) as DrawExercise;
    e.canvas = { height: 600, background_svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 600"><image href="file:///C:/Windows/win.ini"/></svg>', background_alt: 'A pair of axes.' };
    services.db.update(contentVersions).set({ body }).where(eq(contentVersions.id, version.id)).run();

    await act(lessonId, { type: 'answer', response: sketch() });
    const step = current(await (await act(lessonId, { type: 'confidence', value: 90 })).json());
    if (step.type !== 'verify') throw new Error('expected a check from memory');
    expect(step.result).toMatchObject({ grade: 'ungradable', ungradableReason: UNGRADABLE_MEDIA.background });
    expect(step.canRetry).toBe(true);
    expect(receiptsOf(item)[0]).toMatchObject({ grade: 'ungradable', rating: null, graderIdentity: 'code' });
    // No image was made and nothing was sent.
    expect(calls('answer.grade_image')).toHaveLength(imageCallsBefore);
    expect(rows().some((r) => r.itemId === item)).toBe(false);
    expect(cardOf(skill.id, nodeKey)).toEqual(cardBefore);
    expect(nodeState(skill.id, nodeKey)).toBe(stateBefore);
  });

  it('skipping is recorded as not measured, with no "how sure" pick, and never as a miss', async () => {
    const { lessonId, item, skill, nodeKey } = await atSketchCheck();
    const cardBefore = cardOf(skill.id, nodeKey)!;
    const stateBefore = nodeState(skill.id, nodeKey);
    const callsBefore = calls().length;
    const step = current(await (await act(lessonId, { type: 'answer', response: { type: 'draw_canvas', strokes: [], skipped: true } })).json());
    if (step.type !== 'verify') throw new Error('expected a check from memory');
    // A skip is the learner's answer: the right answer is shown, and so the question cannot be tried again.
    expect(step).toMatchObject({ phase: 'graded', confidence: null, canRetry: false, assistance: 'open' });
    expect(step.answer_md).not.toBeNull();
    expect((await act(lessonId, { type: 'retry' })).status).toBe(409);
    expect(step.result).toMatchObject({ grade: 'ungradable', ungradableReason: SKIPPED_MEDIA });
    expect(receiptsOf(item)[0]).toMatchObject({ grade: 'ungradable', rating: null, confidence: null, graderIdentity: 'code', production: '' });
    expect(calls().length).toBe(callsBefore);
    expect(cardOf(skill.id, nodeKey)).toEqual(cardBefore);
    expect(nodeState(skill.id, nodeKey)).toBe(stateBefore);
    // The lesson goes on.
    expect((await act(lessonId, { type: 'continue' })).status).toBe(200);
  });

  it('"I don’t know" on a picture question is an answer, and it is a miss, by code', async () => {
    const { lessonId, item } = await atSketchCheck();
    const callsBefore = calls().length;
    await act(lessonId, { type: 'answer', response: { type: 'draw_canvas', strokes: [] } });
    const step = current(await (await act(lessonId, { type: 'confidence', value: null })).json());
    if (step.type !== 'verify') throw new Error('expected a check from memory');
    expect(step.result).toMatchObject({ grade: 'lapsed' });
    expect(step.canRetry).toBe(false);
    expect(receiptsOf(item)[0]).toMatchObject({ grade: 'lapsed', rating: 'again', graderIdentity: 'code' });
    expect(calls().length).toBe(callsBefore);
  });

  it('an upload from memory: a good picture gets a receipt; one too small to make out, or one that has gone missing, is not graded', async () => {
    const { lessonId, dto, skill } = await lesson();
    let at = await play(lessonId, dto, verify('upload'));
    const step = current(at);
    if (step.type !== 'verify') throw new Error('expected a check from memory');
    const item = step.exercise.id;
    const stateBefore = nodeState(skill.id, step.nodeKey);
    const cardBefore = cardOf(skill.id, step.nodeKey);
    const imageCalls = () => calls('answer.grade_image').length;
    const before = imageCalls();
    const answer = async (bytes: Buffer, spoil?: (id: string) => void) => {
      const up: MediaUploadDto = await (await upload(lessonId, item, bytes)).json();
      await act(lessonId, { type: 'answer', response: { type: 'upload_critique', image_id: up.id } });
      spoil?.(up.id);
      const graded = current(await (await act(lessonId, { type: 'confidence', value: 70 })).json());
      if (graded.type !== 'verify') throw new Error('expected a check from memory');
      return graded;
    };

    // Too small to make out: code says so, and no call is made.
    let graded = await answer(await picture(20, 12));
    expect(graded.result).toMatchObject({ grade: 'ungradable', ungradableReason: UNGRADABLE_MEDIA.tooSmall(20, 12) });
    expect(graded.canRetry).toBe(true);
    // A picture too small to judge must not be a way to read the answer and then give it.
    expect(graded).toMatchObject({ assistance: 'after_grading', answer_md: null, explanation_md: null });
    expect(imageCalls()).toBe(before);

    // The file has gone from the disk between the answer and the grade.
    await act(lessonId, { type: 'retry' });
    graded = await answer(await picture(400, 300), (id) => rmSync(fileOf(id)));
    expect(graded.result).toMatchObject({ grade: 'ungradable', ungradableReason: UNGRADABLE_MEDIA.unreadable });
    expect(imageCalls()).toBe(before);

    // The file on disk is no longer a picture.
    await act(lessonId, { type: 'retry' });
    graded = await answer(await picture(400, 300), (id) => writeFileSync(fileOf(id), 'overwritten with text'));
    expect(graded.result).toMatchObject({ grade: 'ungradable', ungradableReason: UNGRADABLE_MEDIA.unreadable });
    expect(imageCalls()).toBe(before);

    // None of the three moved anything.
    expect(receiptsOf(item).map((r) => [r.grade, r.rating])).toEqual([['ungradable', null], ['ungradable', null], ['ungradable', null]]);
    expect(nodeState(skill.id, step.nodeKey)).toBe(stateBefore);
    expect(cardOf(skill.id, step.nodeKey)).toEqual(cardBefore);

    await act(lessonId, { type: 'retry' });
    graded = await answer(await picture(400, 300));
    expect(graded.result).toMatchObject({ grade: 'recalled' });
    expect(graded.canRetry).toBe(false);
    expect(imageCalls()).toBe(before + 1);
    expect(receiptsOf(item).at(-1)).toMatchObject({ grade: 'recalled', rating: 'easy', production: '[An uploaded picture.]' });
    at = await (await act(lessonId, { type: 'continue' })).json();
    expect(at.view!.steps.length).toBeGreaterThan(0);
  });

  it('a picture that belongs to another profile is never read, sent or graded', async () => {
    const other: string = (await (await post('/api/profiles', { displayName: 'Bo', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).json()).id;
    const theirs = await lesson(other);
    const theirItem = theirs.body.exercises.find((e) => e.type === 'upload_critique')!.id;
    const secret: MediaUploadDto = await (await upload(theirs.lessonId, theirItem, await picture(400, 300), other)).json();

    const { lessonId, dto } = await lesson();
    const at = await play(lessonId, dto, verify('upload'));
    const item = exerciseId(current(at));
    const before = mock.requests.length;
    await act(lessonId, { type: 'answer', response: { type: 'upload_critique', image_id: secret.id } });
    const graded = current(await (await act(lessonId, { type: 'confidence', value: 70 })).json());
    if (graded.type !== 'verify') throw new Error('expected a check from memory');
    expect(graded.result).toMatchObject({ grade: 'ungradable', ungradableReason: UNGRADABLE_MEDIA.unreadable });
    expect(mock.requests.length).toBe(before);
    expect(receiptsOf(item)[0]).toMatchObject({ grade: 'ungradable', rating: null });
    // Their picture is still theirs alone.
    expect(rows().find((r) => r.id === secret.id)).toMatchObject({ profileId: other, attemptId: null });
  });
});

describe('what was sent, and what an export holds', () => {
  it('shows a picture with its call for 30 days, then neither; and marks one that has been deleted', async () => {
    const { skill, lessonId, dto } = await lesson();
    const at = await play(lessonId, dto, practice('sketch'));
    expect(current(at).type).toBe('exercise');
    await act(lessonId, { type: 'answer', response: sketch() });
    const logged = calls('answer.grade_image')[0]!;
    const shown = async (): Promise<CallDetailDto> => (await call(`/api/calls/${logged.id}`)).json();
    expect((await shown()).images).toHaveLength(1);
    expect((await shown()).images![0]!.available).toBe(true);

    // The skill is deleted: the call's summary stays, and the picture is reported as gone.
    await call(`/api/skills/${skill.id}`, { method: 'DELETE' });
    const after = await shown();
    expect(after.images).toEqual([expect.objectContaining({ available: false, width: null, height: null })]);

    // Past the retention window the request is no longer served, and so neither is its list of pictures.
    services.db.update(aiCallLog).set({ createdAt: Date.now() - 31 * DAY }).where(eq(aiCallLog.id, logged.id)).run();
    const old = await shown();
    expect(old.request).toBeNull();
    expect(old.images).toEqual([]);
  });

  it('an export lists each picture and says plainly that the picture files are not in it', async () => {
    const { lessonId, dto } = await lesson();
    const at = await play(lessonId, dto, practice('upload'));
    const item = exerciseId(current(at));
    const up: MediaUploadDto = await (await upload(lessonId, item, await picture(300, 200))).json();
    await act(lessonId, { type: 'answer', response: { type: 'upload_critique', image_id: up.id } });
    const exported: ProfileExportDto = await (await call(`/api/profiles/${profileId}/export`)).json();
    // Every picture is listed: the upload, and the images made of the drawings that were judged on the way here.
    expect(exported.json.tables.media_assets!.map((r) => r.kind).sort()).toEqual(['drawing', 'drawing', 'upload']);
    const listed = exported.json.tables.media_assets!.filter((r) => r.kind === 'upload');
    expect(listed[0]).toMatchObject({ id: up.id, kind: 'upload', mime: 'image/png', width: 300, height: 200 });
    // Rows only: no file, no path, no bytes.
    expect(Object.keys(listed[0]!).sort()).toEqual(['attempt_id', 'bytes', 'created_at', 'expires_at', 'height', 'id', 'item_id', 'keep', 'kind', 'lesson_id', 'mime', 'profile_id', 'scope', 'sha256', 'skill_id', 'source', 'updated_at', 'width']);
    expect(JSON.stringify(exported.json)).not.toContain(readFileSync(fileOf(up.id)).toString('base64').slice(0, 40));
    expect(exported.passportMd).toContain('Pictures you uploaded are files, and they are not included');
    expect(exported.passportMd).toContain('Drawings are different: they are stored as strokes inside your answers, so they are included.');
  });
});
