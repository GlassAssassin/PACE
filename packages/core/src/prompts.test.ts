import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { promptVersion, readTemplate, renderPrompt } from './prompts';
import { REPO_PROMPTS } from './testing';
import { alternativeExplanationSchema } from './lessons/schema';

const vars = { appName: 'PACE', instructionLanguage: 'Spanish', today: '2026-11-09' };

describe('prompts', () => {

  it('keeps the builder example alternatives compatible with the lesson schema, including optional widgets', () => {
    const template = readTemplate({ dir: REPO_PROMPTS }, '08_lesson_builder.md');
    const example = JSON.parse(template.match(/```json\r?\n([\s\S]*?)\r?\n```/)![1]!) as { segments: { alt_explanations?: unknown[] }[] };
    const alternatives = example.segments.flatMap((segment) => segment.alt_explanations ?? []).map((alt) => alternativeExplanationSchema.parse(alt));
    expect(alternatives.some((alt) => alt.format === 'interactive' && alt.widget)).toBe(true);
    for (const alt of alternatives) {
      if (!alt.widget) continue;
      expect(alt.widget).not.toHaveProperty('prediction_gate');
      expect(alt.widget).not.toHaveProperty('explain_prompt');
      expect(alt.widget).not.toHaveProperty('retrieval_prompts');
    }
  });

  it('renders shared principles plus the task prompt with no placeholders left', () => {
    const r = renderPrompt({ dir: REPO_PROMPTS }, 'dev_selftest.md', vars);
    expect(r.system).toContain('You are the learning engine inside **PACE**');
    expect(r.system).toContain('Engine self-test');
    expect(r.system).toContain('Spanish');
    expect(r.system).toContain('The input JSON is the user message.');
    expect(r.system).not.toMatch(/\{\{\w+\}\}/);
  });

  it('every shipped task prompt renders without leftover placeholders', () => {
    for (const file of readdirSync(REPO_PROMPTS).filter((f) => f.endsWith('.md') && f !== '00_shared_principles.md')) {
      const r = renderPrompt({ dir: REPO_PROMPTS }, file, vars);
      expect(r.system, file).not.toMatch(/\{\{(app_name|instruction_language|today|input_json)\}\}/);
    }
  });

  it('gives a stable version hash that changes when a template changes', () => {
    const v1 = promptVersion({ dir: REPO_PROMPTS }, 'dev_selftest.md');
    expect(promptVersion({ dir: REPO_PROMPTS }, 'dev_selftest.md')).toBe(v1);
    const overrides = mkdtempSync(join(tmpdir(), 'pace-prompts-'));
    writeFileSync(join(overrides, 'dev_selftest.md'), '# Edited\n\n{{input_json}}\n');
    expect(promptVersion({ dir: REPO_PROMPTS, overridesDir: overrides }, 'dev_selftest.md')).not.toBe(v1);
    expect(readTemplate({ dir: REPO_PROMPTS, overridesDir: overrides }, 'dev_selftest.md')).toContain('# Edited');
  });

  it('refuses file names that could escape the prompts folder', () => {
    expect(() => readTemplate({ dir: REPO_PROMPTS }, '../secrets.md')).toThrow();
  });
});
