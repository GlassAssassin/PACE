import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const SHARED_PROMPT = '00_shared_principles.md';
const INPUT_AS_USER_MESSAGE = 'The input JSON is the user message.';

export interface PromptVars {
  appName: string;
  instructionLanguage: string;
  today: string;
}

export interface RenderedPrompt {
  system: string;
  /** Hash of the prompt templates (shared + task), stored with every output and call. */
  version: string;
}

export interface PromptSource {
  /** The prompts shipped with the app. */
  dir: string;
  /** The owner's local edits (Settings → Advanced → Prompts). A file here wins over the shipped one. */
  overridesDir?: string;
}

export function readTemplate(source: PromptSource, file: string): string {
  if (!/^[\w.-]+\.md$/.test(file)) throw new Error(`Bad prompt file name: ${file}`);
  if (source.overridesDir) {
    const override = join(source.overridesDir, file);
    if (existsSync(override)) return readFileSync(override, 'utf8');
  }
  return readFileSync(join(source.dir, file), 'utf8');
}

export function promptVersion(source: PromptSource, file: string): string {
  const text = `${readTemplate(source, SHARED_PROMPT)}\n${readTemplate(source, file)}`;
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function fill(template: string, vars: PromptVars, input: string): string {
  return template
    .replaceAll('{{app_name}}', vars.appName)
    .replaceAll('{{instruction_language}}', vars.instructionLanguage)
    .replaceAll('{{today}}', vars.today)
    .replaceAll('{{input_json}}', input);
}

/**
 * Builds the system prompt: shared principles + the task prompt.
 * By default the input travels separately as the user message (spec/04 §4.4);
 * pass `inlineInput` to embed it instead.
 */
export function renderPrompt(source: PromptSource, file: string, vars: PromptVars, inlineInput?: string): RenderedPrompt {
  const input = inlineInput ?? INPUT_AS_USER_MESSAGE;
  const shared = fill(readTemplate(source, SHARED_PROMPT), vars, input);
  const task = fill(readTemplate(source, file), vars, input);
  return { system: `${shared}\n\n---\n\n${task}`, version: promptVersion(source, file) };
}

/** Local calendar date, YYYY-MM-DD. */
export function localDate(now: number): string {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
