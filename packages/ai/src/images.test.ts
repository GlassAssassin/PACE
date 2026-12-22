// How a picture reaches an engine (spec/10 §10.8). For Claude Code it goes in on stdin as an image
// block, with every tool still off; nothing of it is ever on the command line. These tests check
// the command line and the bytes written to stdin. They do not run Claude Code: the real engine
// has never been sent a picture by this app.
import { describe, expect, it } from 'vitest';
import { gradeOutput, type RequestImage, type StructuredRequest } from '@pace/core';
import { ClaudeCodeAdapter, imageMessage, structuredArgs } from './claudeCode';
import { demoImageGrade, showsPictures } from './demoMedia';
import { MockAdapter } from './mock';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 1, 0, 8, 6, 0, 0, 0, 1, 2, 3, 4]);
const image: RequestImage = { mediaId: '01JD8QZX7M3N5P6R7S8T9V0WXY', mime: 'image/png', data: PNG };

describe('a picture on its way to Claude Code', () => {
  const promptFile = String.raw`C:\tmp\pace-call-x\system.md`;
  const schema = JSON.stringify({ type: 'object' });

  it('adds one flag to the command line and nothing else: no bytes, no file, no path', () => {
    const plain = structuredArgs(promptFile, schema, ['--model', 'sonnet']);
    const withPicture = structuredArgs(promptFile, schema, ['--model', 'sonnet'], true);
    expect(withPicture.filter((a) => !plain.includes(a))).toEqual(['--input-format']);
    expect(withPicture[withPicture.indexOf('--input-format') + 1]).toBe('stream-json');
    expect(withPicture.length).toBe(plain.length + 2);
    // Every tool stays off: the model is given the picture, never a way to open a file.
    expect(withPicture[withPicture.indexOf('--tools') + 1]).toBe('');
    expect(withPicture).toContain('--safe-mode');
    const all = withPicture.join(' ');
    for (const leak of [Buffer.from(PNG).toString('base64'), image.mediaId, '.png', 'image/', 'Read', '--add-dir', '--allowedTools']) expect(all).not.toContain(leak);
    expect(plain).not.toContain('--input-format');
  });

  it('writes the picture and the input to stdin as one stream-json user message', () => {
    const input = JSON.stringify({ items: [{ sid: 'a.1', image: { media_id: image.mediaId } }], note: 'line one\nline "two"' });
    const line = imageMessage(input, [image]);
    expect(line.endsWith('\n')).toBe(true);
    expect(line.trimEnd()).not.toContain('\n');
    const message = JSON.parse(line);
    expect(message).toEqual({
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(PNG).toString('base64') } },
          { type: 'text', text: input },
        ],
      },
    });
    // The bytes that come out are the bytes that went in.
    expect(Buffer.from(message.message.content[0].source.data, 'base64').equals(Buffer.from(PNG))).toBe(true);
    // The picture comes first, then the input that refers to it by id.
    expect(JSON.parse(message.message.content[1].text).items[0].image.media_id).toBe(image.mediaId);
  });

  it('says it can be sent pictures', () => {
    const adapter = new ClaudeCodeAdapter({ tierMap: () => ({ deep: 'default', standard: 'default', fast: 'default' }) });
    expect(adapter.supportsImages).toBe(true);
  });
});

describe('the Demo grader for a picture', () => {
  const item = (over: { made_with: 'canvas' | 'upload'; strokes?: number; width?: number; height?: number }) => ({
    sid: 'attempt.1',
    item: { rubric: [{ id: 'c1', points: 2, core: true }, { id: 'c2', points: 1, core: false }] },
    image: { media_id: image.mediaId, mime: 'image/png', width: over.width ?? 1000, height: over.height ?? 600, made_with: over.made_with },
    tool_results: over.made_with === 'canvas' ? [{ tool: 'canvas', strokes: over.strokes ?? 0 }] : [{ tool: 'upload' }],
  });
  const request = (images: RequestImage[] | undefined, input: unknown): StructuredRequest => ({ taskId: 'answer.grade_image', tier: 'standard', systemPrompt: 's', inputJson: JSON.stringify(input), jsonSchema: {}, timeoutMs: 1000, images });
  /** `null` sends a request with no pictures at all. */
  const grade = async (it: ReturnType<typeof item>, images: RequestImage[] | null = [image]) => {
    const input = { items: [it] };
    const out = gradeOutput.parse((await new MockAdapter().runStructured(request(images ?? undefined, input))).output);
    return out.results[0]!;
  };

  it('counts a drawing of two or more strokes as complete and one stroke as partly there, and says it never looked', async () => {
    const full = await grade(item({ made_with: 'canvas', strokes: 3 }));
    expect(full).toMatchObject({ sid: 'attempt.1', grade: 'recalled', ungradable_reason: null });
    expect(full.criteria.map((c) => [c.criterion_id, c.status, c.points_awarded])).toEqual([['c1', 'met', 2], ['c2', 'met', 1]]);
    expect(full.feedback_line).toContain('does not look at the picture');
    const partial = await grade(item({ made_with: 'canvas', strokes: 1 }));
    expect(partial.grade).toBe('partial');
    expect(partial.criteria.map((c) => c.status)).toEqual(['met', 'missed']);
  });

  it('counts an upload by its size', async () => {
    expect((await grade(item({ made_with: 'upload', width: 640, height: 480 }))).grade).toBe('recalled');
    expect((await grade(item({ made_with: 'upload', width: 640, height: 150 }))).grade).toBe('partial');
  });

  it('says it could not see a picture when none came with the request, and never guesses', async () => {
    for (const images of [null, [], [{ ...image, mediaId: '01JD8QZX7M3N5P6R7S8T9V0AAA' }]]) {
      const none = await grade(item({ made_with: 'canvas', strokes: 5 }), images);
      expect(none.grade).toBe('ungradable');
      expect(none.criteria).toEqual([]);
      expect(none.ungradable_reason).toMatch(/No picture arrived .* It does not count against you\.$/);
    }
    // Called as a plain function (no request at all), it says the same.
    const direct = gradeOutput.parse(demoImageGrade({ items: [item({ made_with: 'upload' })] }));
    expect(direct.results[0]!.grade).toBe('ungradable');
  });

  it('the mock engine takes pictures, and a test can make it one that does not', () => {
    const mock = new MockAdapter();
    expect(mock.supportsImages).toBe(true);
    mock.supportsImages = false;
    expect(mock.supportsImages).toBe(false);
  });

  it('gives picture exercises only to a skill whose name asks for them', () => {
    for (const title of ['Drawing diagrams', 'Sketching for beginners', 'Reading graphs', 'Logo design', 'How to draw']) expect(showsPictures(title), title).toBe(true);
    for (const title of ['Percentages', 'Python programming', 'Music theory basics', 'Withdrawing money', 'Photography', undefined]) expect(showsPictures(title), String(title)).toBe(false);
  });
});
