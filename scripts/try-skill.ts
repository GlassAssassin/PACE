// Drives one skill through the real pipeline (teachability → outline → first levels) and prints
// what came back, how long it took and what it used. It is the seed of the benchmark harness.
//
//   pnpm try:skill "Percentages and ratios" --goal "Check discounts when shopping"
//   pnpm try:skill "First aid" --stop check          stop after the teachability check
//   pnpm try:skill "Spanish" --mock                  use the demo engine (no AI calls)
//   pnpm try:skill "Statistics" --deep sonnet        use another model for the deep tier
//
// It uses a throwaway data folder, so it never touches your own profiles, and your own Claude Code.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePaths, type SkillDetailDto } from '../packages/core/src/index';
import { aiCallLog, asc, engineConfig, eq } from '../packages/db/src/index';
import { createApp } from '../apps/server/src/app';
import { createServices } from '../apps/server/src/services';

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};
const request = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--')) ?? args[0];
if (!request || request.startsWith('--')) {
  console.error('Usage: pnpm try:skill "<what to learn>" [--goal "..."] [--stop check|outline] [--deep <model>] [--mock] [--out <file>]');
  process.exit(2);
}
const stop = flag('stop') ?? 'levels';
const PORT = 5397;
const root = fileURLToPath(new URL('..', import.meta.url));

const services = createServices({
  paths: resolvePaths(mkdtempSync(join(tmpdir(), 'pace-try-'))),
  promptsDir: join(root, 'runtime-prompts'),
  version: 'try-skill',
});
const config = services.config();
services.db
  .update(engineConfig)
  .set({ adapter: args.includes('--mock') ? 'mock' : 'claude_code', tierMap: { ...config.tierMap, deep: flag('deep') ?? config.tierMap.deep } })
  .where(eq(engineConfig.id, 'default'))
  .run();
const app = createApp({ launchSecret: null /* in-process only: no port is opened */, services, port: PORT });

let profileId = '';
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { host: `127.0.0.1:${PORT}`, 'x-pace-token': services.token, 'content-type': 'application/json' };
  if (profileId) headers['x-pace-profile'] = profileId;
  const res = await app.request(`http://127.0.0.1:${PORT}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = (await res.json()) as T & { error?: string; issues?: string[] };
  if (!res.ok) throw new Error(`${method} ${path}: ${json.error ?? res.status} ${(json.issues ?? []).join(' ')}`);
  return json;
}
const settled = async (id: string): Promise<SkillDetailDto> => {
  await services.jobs.idle();
  return call<SkillDetailDto>('GET', `/api/skills/${id}`);
};
const say = (title: string, lines: string[]) => console.log(`\n== ${title} ==\n${lines.join('\n')}`);

async function main(): Promise<SkillDetailDto> {
  profileId = (
    await call<{ id: string }>('POST', '/api/profiles', {
      displayName: 'Tester',
      ageRange: '30_49',
      instructionLanguage: 'English',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      dailyMinutesDefault: 30,
    })
  ).id;
  const created = await call<SkillDetailDto>('POST', '/api/skills', {
    requestText: request,
    goal: flag('goal') ?? '',
    targetLevel: flag('level') ?? null,
    deadline: flag('deadline') ?? null,
    dailyMinutes: Number(flag('minutes') ?? 30),
    daysPerWeek: Number(flag('days') ?? 5),
    equipmentReported: flag('equipment') ?? '',
    priorExperience: flag('experience') ?? '',
  });

  let skill = await settled(created.id);
  const t = skill.teachability;
  if (!t) {
    say('Teachability', [`step: ${skill.step}`, `error: ${skill.job?.error ?? 'none'}`]);
    return skill;
  }
  say('Teachability', [
    `title: ${skill.title} (${skill.domain})`,
    `tier: ${t.tier} (the model said ${t.modelTier}); overall score ${t.overallScore}`,
    ...t.tierNotes.map((n) => `app rule: ${n}`),
    `scores: ${Object.entries(t.report.dimension_scores).map(([k, v]) => `${k}=${v}`).join(', ')}`,
    `in scope: ${t.report.in_scope.length}; out of scope: ${t.report.out_of_scope.length}; alternatives: ${t.report.alternatives.length}`,
    `equipment: ${skill.equipment.map((e) => `${e.name}${e.required ? ' (needed)' : ''}`).join('; ') || 'none'}`,
    `message: ${t.report.user_message_md}`,
  ]);
  if (stop === 'check' || skill.step !== 'confirm_scope') return skill;

  await call('POST', `/api/skills/${skill.id}/confirm`);
  skill = await settled(skill.id);
  if (!skill.map) {
    say('Outline', [`step: ${skill.step}`, `error: ${skill.job?.error ?? 'none'}`]);
    return skill;
  }
  const e = skill.map.estimate;
  say('Outline', [
    `${skill.map.title} · ${skill.map.framework.name}${skill.map.framework.is_official ? '' : ' (not an official standard)'}`,
    `strands: ${skill.map.strands.map((s) => s.label).join(', ')}`,
    ...skill.map.levels.map((l) => `${l.key} ${l.name} [${l.frameworkEquivalent}] ${l.estHours} h · ${l.units.length} units · ${l.canDo.length} can-do`),
    `starts at ${skill.map.startLevelKey}; about ${e.hours} h, ${e.weeks} weeks at ${e.weeklyMinutes} min a week, done ${e.finishDate}; fits deadline: ${String(e.fitsDeadline)}`,
  ]);
  if (stop === 'outline' || skill.step !== 'review_outline') return skill;

  await call('POST', `/api/skills/${skill.id}/outline/approve`);
  skill = await settled(skill.id);
  say(
    'Concept nodes',
    skill.map!.levels
      .filter((l) => l.mapState === 'mapped')
      .flatMap((l) => [
        `${l.key} ${l.name}: ${l.units.reduce((n, u) => n + u.nodes.length, 0)} nodes`,
        ...l.units.flatMap((u) => u.nodes.map((n) => `  ${n.key} [${n.kind}${n.hasVariantTemplate ? ', template' : ''}] ${n.title} (${n.estMinutes} min; needs ${n.requires.join(', ') || 'nothing'})`)),
      ])
      .concat(`step: ${skill.step}${skill.job?.error ? `; error: ${skill.job.error}` : ''}`),
  );
  return skill;
}

try {
  const skill = await main();
  const calls = services.db.select().from(aiCallLog).orderBy(asc(aiCallLog.createdAt)).all();
  say(
    'AI calls',
    calls.map(
      (c) =>
        `${c.taskId} #${c.attempt} ${c.status} · ${c.model ?? '?'} · ${((c.durationMs ?? 0) / 1000).toFixed(0)} s · in ${c.usage?.inputTokens ?? 0} / out ${c.usage?.outputTokens ?? 0}${c.error ? `\n    ${c.error.slice(0, 600)}` : ''}`,
    ),
  );
  const out = flag('out');
  if (out) {
    mkdirSync(join(out, '..'), { recursive: true });
    writeFileSync(out, JSON.stringify({ skill, calls }, null, 2), 'utf8');
    console.log(`\nFull result written to ${out}`);
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  services.close();
  // Give Windows a moment to release the temp folder's files before the process ends.
  setTimeout(() => process.exit(), 1500);
}
