// The prompt editor (spec/04 §4.4): Settings → Prompts lets the owner read the instructions each AI
// task gets, change them locally, and put the shipped version back. An edit is a file in the data
// folder that wins over the shipped one; the shipped prompts themselves are never written to.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { z } from 'zod';
import { promptVersion, type PromptDetailDto, type PromptSummaryDto } from '@pace/core';
import type { Services } from './services';

const FILE = /^[\w.-]+\.md$/;
const MAX_CHARS = 200_000;
/** Markers a prompt must keep, because code fills them in or the model is told to expect them. */
const PLACEHOLDER = /\{\{[a-z_]+\}\}/g;

const titleOf = (text: string, file: string): string => /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? file;
const taskOf = (text: string): string | null => /\*\*Task:\*\*\s*`([^`]+)`/.exec(text)?.[1] ?? null;

export function registerPromptRoutes(app: Hono, s: Services): void {
  const shippedDir = s.promptsDir;
  const overridesDir = s.paths.promptOverrides;
  const source = { dir: shippedDir, overridesDir };
  /** Only prompts the app ships can be read or edited: the name must be one of its own files. */
  const known = (file: string): boolean => FILE.test(file) && existsSync(join(shippedDir, file));
  const shipped = (file: string): string => readFileSync(join(shippedDir, file), 'utf8');
  const override = (file: string): string | null => (existsSync(join(overridesDir, file)) ? readFileSync(join(overridesDir, file), 'utf8') : null);
  const detail = (file: string): PromptDetailDto => {
    const base = shipped(file);
    const mine = override(file);
    return { file, title: titleOf(base, file), task: taskOf(base), edited: mine !== null, version: promptVersion(source, file), shipped: base, current: mine ?? base };
  };

  app.get('/api/prompts', (c) => {
    const files = readdirSync(shippedDir).filter((f) => FILE.test(f)).sort();
    const list: PromptSummaryDto[] = files.map((file) => {
      const base = shipped(file);
      return { file, title: titleOf(base, file), task: taskOf(base), edited: override(file) !== null };
    });
    return c.json(list);
  });

  app.get('/api/prompts/:file', (c) => {
    const file = c.req.param('file');
    return known(file) ? c.json(detail(file)) : c.json({ error: 'No such prompt.' }, 404);
  });

  app.put('/api/prompts/:file', async (c) => {
    const parsed = z.object({ text: z.string().min(1).max(MAX_CHARS) }).safeParse(await c.req.json().catch(() => null));
    const file = c.req.param('file');
    if (!known(file)) return c.json({ error: 'No such prompt.' }, 404);
    if (!parsed.success) return c.json({ error: 'The prompt can\'t be empty, and has to stay under 200,000 characters.' }, 400);
    const base = shipped(file);
    const text = parsed.data.text.replace(/\r\n/g, '\n');
    // A marker the app fills in must not be lost, or the task would run without its input.
    const missing = [...new Set(base.match(PLACEHOLDER) ?? [])].filter((p) => !text.includes(p));
    if (missing.length > 0) return c.json({ error: `Keep ${missing.join(', ')} in the prompt: the app fills ${missing.length === 1 ? 'it' : 'them'} in.` }, 400);
    if (text === base.replace(/\r\n/g, '\n')) rmSync(join(overridesDir, file), { force: true });
    else {
      mkdirSync(overridesDir, { recursive: true });
      writeFileSync(join(overridesDir, file), text, 'utf8');
    }
    return c.json(detail(file));
  });

  // Reset to default: the local edit goes, and the shipped prompt is used again.
  app.delete('/api/prompts/:file', (c) => {
    const file = c.req.param('file');
    if (!known(file)) return c.json({ error: 'No such prompt.' }, 404);
    rmSync(join(overridesDir, file), { force: true });
    return c.json(detail(file));
  });
}
