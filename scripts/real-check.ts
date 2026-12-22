// Owner: checks newer features in throwaway PACE apps; never opens your profiles.
// pnpm eval:real-check --mock tests the harness with no AI; without flags it prints a free plan.
// Real runs require --yes and use your Claude subscription. Build first: pnpm build.
// Demo estimates including fresh setup: widgets 7, code 7, music 7, exam 10, sitting 16, rewrite 10 calls.
// Repairs/regeneration add calls; --max-calls 60 caps the whole run before dispatch, including repairs.
// Run separately with --only widgets (or code,music,exam,sitting,rewrite,learner,strokes,answers,gap,pictures); --stop stops at the first failure.
// Timestamped .md: outcomes and What to fix. Matching .json: exact task/repair/feature evidence.
// Demo results say nothing about real model quality. See docs/REAL_CHECK.md.
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from '@playwright/test';
import { createApp } from '../apps/server/src/app';
import { createSandboxApp } from '../apps/server/src/sandbox';
import { contextOf, stateOf } from '../apps/server/src/reviews';
import { botAction } from '../packages/core/src/testing';
import { createServices, readCallBody, type Services } from '../apps/server/src/services';
import { attachProjectPictures, clearProjectDraft, clearReplacedPictures, handInKindProblem, handInPictures, handInPicturesProblem, readHandIn, storedHandIn, takeProjectPicture } from '../apps/server/src/capstone';
import { projectHandInCalls } from '../apps/server/src/gradeAnswer';
import { courseShape, createUnitCheck, heldForGap, standsBeside, currentReviewItem, designFor, entryExercise, pretestItems, proposeChange, resolvePaths, startExamRun, unitCheckPlan, unitTargets, type ExamBody, type ExamSittingDto, type HowYouLearnDto, type MediaUploadDto, type ProjectHandIn, type LessonAction, type LessonOutput, type LessonPlayDto, type ProbePlayDto, type ReviewPlayDto, type UnitCheckDto, type ReportDto, type SkillDetailDto } from '../packages/core/src/index';
import { chartPng, gapMapEvidence, imageBlockCount, noteReplyEvidence, noteWordingFinding, sittingAnswer, sittingAnswerEvidence, sittingGradingEvidence, sittingQuestions, sittingScoreNumbers, type SittingChoice } from '../packages/core/src/evals/realCheckExtras';
import { lessonExerciseSchema } from '../packages/core/src/code/schema';
import { answerEvidence, answerFromKey, wrongProbeAnswer, type GivenAnswer, CallCounter, EXPECTED_CALLS, JOURNEYS, redact, renderRealCheck, serializeRealCheck, type CheckCall, type CheckJourney, type Journey, type RealCheckRun } from '../packages/core/src/evals/realCheck';
import { computeMusicKey, isMusicExercise, musicMode } from '../packages/core/src/music/exercise';
import { formatValue, keyAgrees } from '../packages/core/src/music/theory';
import { checkWidgetParams } from '../packages/core/src/widgets/checks';
import { alternativeWidgetSchema, widgetAssetSchema } from '../packages/core/src/widgets/schema';
import { randomBytes } from 'node:crypto';

/** This run's launch secret: the check's own window is let in through `/launch` with it, like the real one. */
const launchSecret = randomBytes(32).toString('hex');
import { adaptations, aiCallLog, asc, attempts, capstoneSubmissions, contentVersions, courseMaps, engineConfig, eq, examAttempts, exams, generationJobs, lessons, levelGaps, levels, nodes, profileProbes, receipts, reviewSessions, skills, stamp, taskInstances, unitChecks, units } from '../packages/db/src/index';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const USAGE = 'pnpm eval:real-check [--mock] [--yes] [--only widgets,code,music,exam,sitting,rewrite,learner,strokes,answers,gap,pictures] [--stop] [--max-calls n] [--out dir]';
// Resolve the server's own dependency, as root deliberately has no Hono runtime dependency.
const { serve } = createRequire(new URL('../apps/server/package.json', import.meta.url))('@hono/node-server') as {
  serve(options: { fetch: (request: Request) => Response | Promise<Response>; port: number; hostname: string }): Server;
};
interface Options { mock: boolean; yes: boolean; only: Journey[]; stop: boolean; maxCalls: number; out: string }
function parseArgs(args: string[]): Options {
  const o: Options = { mock: false, yes: false, only: [], stop: false, maxCalls: 60, out: join(ROOT, 'evals/results/real-check') };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--mock') o.mock = true;
    else if (a === '--yes') o.yes = true;
    else if (a === '--stop') o.stop = true;
    else if (a === '--only' || a === '--max-calls' || a === '--out') {
      const v = args[++i];
      if (!v || v.startsWith('--')) throw new Error(`Missing value for ${a}.`);
      if (a === '--out') o.out = resolve(v);
      if (a === '--only') {
        for (const name of v.split(',').map((s) => s.trim())) {
          if (!(JOURNEYS as readonly string[]).includes(name)) throw new Error(`Unknown journey: ${name}.`);
          if (!o.only.includes(name as Journey)) o.only.push(name as Journey);
        }
      }
      if (a === '--max-calls') {
        if (!/^\d+$/.test(v) || !Number.isSafeInteger(Number(v))) throw new Error('--max-calls must be a nonnegative safe integer.');
        o.maxCalls = Number(v);
      }
    } else throw new Error(`Unknown argument: ${a}.`);
  }
  if (!o.only.length) o.only = [...JOURNEYS];
  return o;
}
const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === 'object' ? v as Record<string, unknown> : {};
const array = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const message = (e: unknown): string => e instanceof Error ? e.message : String(e);

/** A reply that came back as text keeps both its ends in the report: the throwaway app, and the reply with it, is deleted when the journey ends. */
const replyText = (body: unknown): Pick<CheckCall, 'replyText'> => typeof body === 'string' ? { replyText: { length: body.length, head: body.slice(0, 600), tail: body.slice(-400) } } : {};

function collect(s: Services, r: CheckJourney): void {
  const instances = new Map(s.db.select().from(taskInstances).all().map((t) => [t.id, t]));
  const jobs = new Map(s.db.select().from(generationJobs).all().map((j) => [j.id, j]));
  const rows = s.db.select().from(aiCallLog).orderBy(asc(aiCallLog.createdAt), asc(aiCallLog.id)).all();
  r.calls = rows.map((c, i): CheckCall => {
    const t = c.taskInstanceId ? instances.get(c.taskInstanceId) : undefined;
    const request = readCallBody(s.paths.callLogs, c.requestRef) as { input?: { mode?: string; repair?: { validation_errors?: string[] } } } | null;
    return { id: c.id, order: i + 1, taskId: c.taskId, instanceId: c.taskInstanceId, jobKind: t?.jobId ? jobs.get(t.jobId)?.kind ?? null : null,
      mode: request?.input?.mode ?? null, attempt: c.attempt + 1, status: c.status, promptVersion: c.promptVersion, model: c.model,
      durationMs: c.durationMs, usage: c.usage, problems: c.error ? [c.error] : [], problemSource: c.error ? (c.status === 'invalid_output' ? 'ai_call_log.error (app truncates to 2000 characters)' : 'ai_call_log.error') : null,
      repairCauses: request?.input?.repair?.validation_errors ?? [], ...replyText(c.status === 'invalid_output' ? readCallBody(s.paths.callLogs, c.responseRef) : null) };
  });
  for (let i = 0; i < r.calls.length; i++) {
    const c = r.calls[i]!;
    const next = r.calls.slice(i + 1).find((n) => n.instanceId === c.instanceId && n.attempt === c.attempt + 1);
    const instance = c.instanceId ? instances.get(c.instanceId) : undefined;
    if (c.status === 'invalid_output' && next?.repairCauses.length) {
      c.problems = next.repairCauses;
      c.problemSource = 'next request repair.validation_errors (complete)';
    } else if (c.status === 'invalid_output' && instance?.status === 'failed' && instance.errors?.length && !next) {
      c.problems = instance.errors;
      c.problemSource = 'task_instances.errors (complete terminal validation)';
    }
  }
  r.tasks = [...instances.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)).map((t) => {
    const calls = r.calls.filter((c) => c.instanceId === t.id);
    return { id: t.id, taskId: t.taskId, mode: calls[0]?.mode ?? null, jobKind: t.jobId ? jobs.get(t.jobId)?.kind ?? null : null,
      attempts: calls.length, status: t.status, errors: t.errors ?? [], callIds: calls.map((c) => c.id) };
  });
  const versions = s.db.select().from(contentVersions).orderBy(asc(contentVersions.createdAt), asc(contentVersions.id)).all();
  const summary = (v: typeof versions[number]) => {
    const body = object(v.body);
    return { id: v.id, ownerId: v.ownerId, kind: v.kind, version: v.version, status: v.status,
      title: body.title ?? null, exerciseTypes: array(body.exercises).map((e) => object(e).type),
      checks: v.checks, verification: v.verification };
  };
  r.findings = versions.filter((v) => v.status === 'rejected').map((v) => ({
    taskId: v.verification.code?.status === 'failed' ? 'lesson.build' : 'content.verify',
    mode: v.verification.code?.status === 'failed' ? 'sandbox' : 'review',
    problems: v.verification.code?.status === 'failed' ? v.verification.code.reasons : [v.verification.rejected ?? 'Version rejected.'],
  }));
  r.published = versions.filter((v) => v.status === 'published' || (v.status === 'superseded' && v.verification.review?.verdict === 'pass')).map(summary);
  r.refused = [
    ...versions.filter((v) => v.status === 'rejected').map(summary),
    ...r.calls.filter((c) => c.status === 'invalid_output').map((c) => ({ call: c.order, task: c.taskId, attempt: c.attempt, problems: c.problems })),
    ...(r.error ? [{ reached: r.reached, reason: r.error }] : []),
  ];
  r.state = { skills: s.db.select().from(skills).all().map((skill) => ({ id: skill.id, title: skill.title, status: skill.status })),
    levels: s.db.select().from(levels).all().map((level) => ({ key: level.levelKey, mapState: level.mapState })),
    jobs: [...jobs.values()].map((j) => ({ id: j.id, kind: j.kind, status: j.status, stage: j.stage, progress: j.progress, error: j.error })),
    lessons: s.db.select().from(lessons).all().map((l) => ({ id: l.id, status: l.status, currentVersionId: l.currentVersionId, failure: l.failure })),
    exams: s.db.select().from(exams).all().map((e) => ({ id: e.id, status: e.status, failure: e.failure, currentVersionId: e.currentVersionId })),
    versions: versions.map(summary), priorState: r.state };

  const widgets: { source: string; segmentId: unknown; alternativeIndex: number | null; nodeId: unknown; widget: unknown; passed: boolean; problems: string[] }[] = [];
  const music: unknown[] = [];
  const inspect = (body: unknown, source: string): void => {
    const b = object(body);
    for (const value of array(b.segments)) {
      const seg = object(value);
      const candidates = [
        { asset: seg.widget, alternativeIndex: null as number | null, format: seg.format },
        ...array(seg.alt_explanations).map((alt, i) => ({ asset: object(alt).widget, alternativeIndex: i, format: object(alt).format })),
      ];
      for (const candidate of candidates) {
        if (!candidate.asset) continue;
        const parsed = (candidate.alternativeIndex === null ? widgetAssetSchema : alternativeWidgetSchema).safeParse(candidate.asset);
        const problems = parsed.success ? checkWidgetParams(parsed.data) : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
        if (candidate.alternativeIndex !== null && candidate.format !== 'interactive') problems.push('An alternative with a widget must be interactive.');
        if (parsed.success && parsed.data.widget === 'concept_minimap' && parsed.data.params.focus !== seg.node_id) problems.push(`params.focus must be ${String(seg.node_id)}.`);
        widgets.push({ source, segmentId: seg.id, alternativeIndex: candidate.alternativeIndex, nodeId: seg.node_id, widget: object(candidate.asset).widget, passed: problems.length === 0, problems });
      }
    }
    for (const value of array(b.exercises)) {
      const e = object(value);
      if (!['music_theory', 'notation_read', 'ear_training'].includes(String(e.type))) continue;
      const parsed = lessonExerciseSchema.safeParse(e);
      const base = { source, itemId: e.id, type: e.type, call: object(e.answer).call, stated: object(e.answer).key };
      try {
        if (!parsed.success) { music.push({ ...base, computed: null, agrees: null, problems: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) }); continue; }
        if (isMusicExercise(parsed.data)) {
          const key = computeMusicKey(parsed.data);
          music.push({ ...base, computed: formatValue(key), agrees: keyAgrees(key, parsed.data.answer.key, musicMode(parsed.data)), problems: [] });
        }
      } catch (e) { music.push({ ...base, computed: null, agrees: null, problems: [message(e)] }); }
    }
  };
  for (const c of rows) if (c.taskId === 'lesson.build') inspect(readCallBody(s.paths.callLogs, c.responseRef), `call:${c.id}`);
  for (const v of versions) if (v.kind === 'lesson') inspect(v.body, `version:${v.id}:${v.status}`);
  const firstBuild = rows.find((c) => c.taskId === 'lesson.build');
  r.features = { ...object(r.features), widgets: widgets.map((w) => ({ ...w,
    paramsPassedFirstTime: widgets.find((x) => x.source === `call:${firstBuild?.id}` && x.segmentId === w.segmentId && x.alternativeIndex === w.alternativeIndex && x.widget === w.widget)?.passed ?? null })),
    musicKeys: music };
}

/** Bind port zero first, then build the app with that exact port for its guards. */
async function listen(factory: (port: number) => { fetch: (request: Request) => Response | Promise<Response> }): Promise<{ server: Server; port: number }> {
  let handler: (request: Request) => Response | Promise<Response> = () => new Response('Starting', { status: 503 });
  const server = serve({ fetch: (req) => handler(req), port: 0, hostname: '127.0.0.1' });
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No isolated TCP port.');
  handler = factory(address.port).fetch;
  return { server, port: address.port };
}
const SUBJECTS: Record<Journey, { request: string; goal: string }> = {
  widgets: { request: 'Interactive algebra: slopes, intercepts and linear graphs', goal: 'Understand how slope and intercept change a graph. Include an interactive explainer from the widget catalog in the first lesson.' },
  code: { request: 'Python programming for beginners', goal: 'Write and test small Python functions. Include a runnable Python code exercise in the first lesson.' },
  music: { request: 'Music theory: notes and intervals', goal: 'Read notes and identify intervals. Include music exercises with keys computed by the app in the first lesson.' },
  exam: { request: 'Algebra: slopes, intercepts and linear graphs', goal: 'Understand linear graphs and check the first level with a written exam.' },
  sitting: { request: 'Algebra: slopes, intercepts and linear graphs', goal: 'Understand linear graphs and check the first level with a written exam.' },
  rewrite: { request: 'Algebra: slopes, intercepts and linear graphs', goal: 'Understand linear graphs through clear examples.' },
  // The same subject as `code`: a course with programs in it is the one whose project can be a program.
  learner: { request: 'Python programming for beginners', goal: 'Write and test small Python functions. Include a runnable Python code exercise in the first lesson.' },
  answers: { request: 'Python programming for beginners', goal: 'Write and test small Python functions. Include a runnable Python code exercise in the first lesson.' },
  strokes: { request: 'Japanese handwriting: hiragana and their stroke order', goal: 'Write the first hiragana by hand with the right stroke order. Include stroke-order writing practice in the first lesson.' },
  gap: { request: 'Jumping into percentages again after a break', goal: 'Start at the second level. Use short typed questions in the first lesson, without code exercises.' },
  pictures: { request: 'Drawing bar charts by hand for a school report', goal: 'Draw clear bar charts. Practice by drawing and hand in the project as pictures. Keep the first lesson simple, without code exercises.' },
};
/** Journeys whose lessons hold code, which an app window must run in the sandbox before they can be published. */
const NEEDS_BROWSER: readonly Journey[] = ['code', 'learner', 'answers'];
async function runJourney(journey: Journey, o: Options, counter: CallCounter, secrets: string[]): Promise<CheckJourney> {
  const subject = SUBJECTS[journey];
  const r: CheckJourney = { journey, subject: subject.request, status: 'failed', startedAt: new Date().toISOString(), finishedAt: '', reached: 'setup', error: null, notes: [], calls: [], tasks: [], features: {}, state: null, published: [], refused: [] };
  let s: Services | undefined;
  let home: string | undefined;
  let browser: Browser | undefined;
  let page: Page | undefined;
  const servers: Server[] = [];
  const browserReports: unknown[] = [];
  const browserProblems: string[] = [];
  try {
    if (NEEDS_BROWSER.includes(journey) && (!existsSync(join(ROOT, 'apps/web/dist/index.html')) || !existsSync(join(ROOT, 'apps/sandbox/dist/runner.html')))) throw new Error('Build the app and sandbox first: pnpm build.');
    home = mkdtempSync(join(tmpdir(), 'pace-real-check-'));
    s = createServices({ paths: resolvePaths(home), promptsDir: join(ROOT, 'runtime-prompts'), version: 'real-check' });
    const services = s;
    secrets.push(s.token);
    s.db.update(engineConfig).set({ adapter: o.mock ? 'mock' : 'claude_code' }).where(eq(engineConfig.id, 'default')).run();
    // This temporary service instance alone gets the run-wide dispatch gate. Holds still use the app's own budget.
    const acquire = s.budget.acquire.bind(s.budget);
    s.budget.acquire = (key) => {
      if (counter.used >= counter.limit) { counter.acquire(); return { refused: counter.reason }; }
      const slot = acquire(key);
      if (!('refused' in slot)) counter.acquire();
      return slot;
    };
    let sandboxUrl: string | null = null;
    let app: ReturnType<typeof createApp>;
    if (NEEDS_BROWSER.includes(journey)) {
      // Bind each origin once; supply its handler after both actual ports are known.
      let sandboxHandler: (request: Request) => Response | Promise<Response> = () => new Response('Starting');
      const realSandbox = await listen(() => ({ fetch: (req) => sandboxHandler(req) }));
      servers.push(realSandbox.server);
      sandboxUrl = `http://127.0.0.1:${realSandbox.port}`;
      const live = await listen((port) => (app = createApp({ services, port, webDist: join(ROOT, 'apps/web/dist'), sandboxOrigin: sandboxUrl, launchSecret })));
      servers.push(live.server);
      sandboxHandler = createSandboxApp({ root: join(ROOT, 'apps/sandbox/dist'), port: realSandbox.port, appOrigins: [`http://127.0.0.1:${live.port}`] }).fetch;
    } else {
      const live = await listen((port) => (app = createApp({ services, port, launchSecret })));
      servers.push(live.server);
    }
    const address = servers.at(-1)!.address();
    if (!address || typeof address === 'string') throw new Error('App server has no port.');
    const port = address.port;
    let profileId = '';
    const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
      const res = await app.request(`http://127.0.0.1:${port}${path}`, { method,
        headers: { host: `127.0.0.1:${port}`, 'x-pace-token': services.token, 'x-pace-profile': profileId, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body) });
      const data = await res.json() as T & { error?: string; issues?: string[] };
      if (!res.ok) throw new Error(`${method} ${path}: ${data.error ?? res.status} ${(data.issues ?? []).join(' ')}`);
      return data;
    };
    /** Jobs that failed in a step whose failure is already on record. */
    const ignored = new Set<string>();
    const settle = async (): Promise<void> => {
      const deadline = Date.now() + 30 * 60_000;
      for (;;) {
        await services.jobs.idle();
        const jobs = services.db.select().from(generationJobs).all();
        const failure = jobs.find((j) => ['failed', 'cancelled'].includes(j.status) && !ignored.has(j.id));
        if (failure) throw new Error(`${failure.kind}: ${failure.status} at ${failure.stage}: ${failure.error ?? 'No reason recorded.'}`);
        const paused = jobs.filter((j) => j.status === 'paused');
        if (!paused.length) return;
        const waitingCode = paused.every((j) => j.kind.startsWith('lesson.') && /Waiting to check this lesson's code/.test(j.error ?? ''));
        if (!waitingCode || !page) throw new Error(`${paused[0]!.kind}: paused at ${paused[0]!.stage}: ${paused[0]!.error ?? 'No reason recorded.'}`);
        if (browserProblems.length) throw new Error(`Browser sandbox unavailable: ${browserProblems.join('; ')}`);
        if (Date.now() > deadline) throw new Error('Timed out after 30 minutes waiting for browser code verification.');
        await delay(100);
      }
    };
    profileId = (await call<{ id: string }>('POST', '/api/profiles', { displayName: 'Real check', ageRange: '30_49', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30 })).id;
    if (NEEDS_BROWSER.includes(journey)) {
      browser = await chromium.launch({ channel: 'msedge', headless: true });
      page = await browser.newPage();
      page.on('pageerror', (e) => browserProblems.push(message(e)));
      page.on('request', (req) => {
        const path = new URL(req.url()).pathname;
        if (/^\/api\/code-checks\/[^/]+\/report$/.test(path)) {
          const data = object(req.postDataJSON());
          browserReports.push({ versionId: path.split('/')[3], report: data.report });
        }
        if (/^\/api\/code-checks\/[^/]+\/release$/.test(path)) browserProblems.push('The app window released its check because the sandbox could not start.');
      });
      await page.addInitScript(({ id, origin }) => {
        if (window.top === window && location.origin === origin) localStorage.setItem('pace.profile', id);
      }, { id: profileId, origin: `http://127.0.0.1:${port}` });
      // In through `/launch`, as the real window is: the session token goes only to a window that came that way.
      await page.goto(`http://127.0.0.1:${port}/launch?k=${launchSecret}`);
      await page.getByRole('navigation', { name: 'Main' }).waitFor({ timeout: 30_000 });
      r.notes.push('Headless Edge opened the real built app. Its CodeChecks component runs reference, starter and broken solutions on the separate sandbox origin; no generated code runs in Node.');
    }
    r.reached = 'teachability';
    let skill = await call<SkillDetailDto>('POST', '/api/skills', { requestText: subject.request, goal: subject.goal, targetLevel: null, deadline: null, dailyMinutes: 30, daysPerWeek: 5, equipmentReported: '', priorExperience: '' });
    const path = `/api/skills/${skill.id}`;
    await settle();
    skill = await call<SkillDetailDto>('GET', path);
    r.state = { skillId: skill.id, skillStep: skill.step, teachability: skill.teachability };
    if (skill.step !== 'confirm_scope') throw new Error(`Teachability refused or incomplete: ${skill.step}; tier ${skill.teachability?.tier ?? 'none'}.`);
    r.reached = 'outline';
    await call('POST', `${path}/confirm`);
    await settle();
    skill = await call<SkillDetailDto>('GET', path);
    if (skill.step !== 'review_outline') throw new Error(`Outline not ready: ${skill.step}.`);
    r.reached = 'level map and first lesson';
    if (journey === 'gap') {
      const map = services.db.select().from(courseMaps).where(eq(courseMaps.skillId, skill.id)).all().at(-1);
      const ordered = map ? services.db.select().from(levels).where(eq(levels.mapId, map.id)).all().sort((a, b) => a.order - b.order) : [];
      const second = ordered[1];
      if (!map || !second) throw new Error('The outline has no second level to start at.');
      if (map.startLevelKey !== second.levelKey) {
        // Approval takes the outline's suggestion. Placement lets a learner accept its result or move down,
        // but there is no route that chooses an arbitrary higher starting level without taking placement.
        services.db.update(courseMaps).set({ startLevelKey: second.levelKey }).where(eq(courseMaps.id, map.id)).run();
        r.notes.push('There is no route to choose any higher starting level by name. Placement accepts its measured result or moves down. The harness set the draft outline\'s startLevelKey to its second level, then approved it through the route. No placement answers or receipts were made up.');
      } else r.notes.push('The outline itself chose its second level. The harness approved that start through the route, without taking placement.');
    }
    await call('POST', `${path}/outline/approve`, { placement: false });
    await settle();
    skill = await call<SkillDetailDto>('GET', path);
    const first = skill.lessons[0];
    if (!first || first.status !== 'ready') throw new Error(first?.failure ?? 'First lesson was not published.');
    const lesson = s.db.select().from(lessons).where(eq(lessons.id, first.id)).get()!;
    const version = s.db.select().from(contentVersions).where(eq(contentVersions.id, lesson.currentVersionId!)).get()!;
    const body = version.body as LessonOutput;
    r.reached = 'first lesson published';
    r.features = { lessonId: lesson.id, versionId: version.id, title: body.title };
    if ((journey === 'gap' || journey === 'pictures') && body.exercises.some((e) => e.type === 'code' || e.type === 'sql')) throw new Error('The first lesson needs the browser code check; this subject was meant to use simple questions.');
    if (journey === 'widgets' && !body.segments.some((seg) => seg.kind === 'resolve' && (seg.widget || seg.alt_explanations.some((alt) => alt.widget)))) throw new Error('Published first lesson has no widget; the requested feature was not exercised.');
    if (journey === 'music' && !body.exercises.some(isMusicExercise)) throw new Error('Published first lesson has no music exercise; the requested feature was not exercised.');
    if (NEEDS_BROWSER.includes(journey) && !body.exercises.some((e) => e.type === 'code' && e.language === 'python')) throw new Error('Published first lesson has no Python code exercise; the requested feature was not exercised.');
    if (journey === 'strokes') {
      const strokes = body.exercises.filter((e) => e.type === 'handwriting_stroke');
      if (!strokes.length) throw new Error('Published first lesson has no stroke-order exercise; the requested feature was not exercised.');
      r.features = { ...object(r.features), strokeExercises: strokes.map((e) => ({ id: e.id, characters: (e as { characters?: string }).characters ?? null })), reviewItemsNamingAnExercise: body.review_items.filter((x) => x.source === 'exercise').length };
    }
    const answers: Record<string, unknown> = {};
    let projectId = '';
    // Each step is tried even when an earlier step failed.
    const found: Record<string, unknown> = {};
    const failed: string[] = [];
    const step = async (name: string, run: () => Promise<Record<string, unknown>>): Promise<void> => {
      r.reached = name;
      try {
        found[name] = await run();
      } catch (e) {
        found[name] = { ...object(found[name]), failed: message(e) };
        failed.push(`${name}: ${message(e)}`);
        // A job that failed here must not stop the steps after it.
        for (const j of services.db.select().from(generationJobs).all()) if (['failed', 'cancelled'].includes(j.status)) ignored.add(j.id);
      }
      r.features = { ...object(r.features), [journey === 'gap' || journey === 'pictures' || journey === 'sitting' ? 'steps' : 'learner']: found };
    };
    type Ledger = { given: GivenAnswer[]; passedOver: { stepId: string; reason: string; action: string; accepted: boolean }[]; details: Record<string, unknown> };
    const answerStep = async (key: string, name: string, run: (log: Ledger) => Promise<void>, allowUnreadable = false) => {
      const log: Ledger = { given: [], passedOver: [], details: { completed: false } };
      // Every answer of a step must be graded as that step's kind: a receipt of another kind is no evidence for it.
      // (A review card that comes back in the same sitting is graded as `relearn`.)
      const kind = { lesson: 'encode', reviews: 'review', probe: 'probe', pretest: 'pretest', project: 'exam' }[key]!;
      const kinds = key === 'reviews' ? [kind, 'relearn'] : [kind];
      await step(name, async () => {
        try { await run(log); }
        catch (e) { log.details.failure = message(e); throw e; }
        finally {
          answers[key] = { ...answerEvidence(log.given, services.db.select().from(receipts).all(), kinds), ...log.details, passedOver: log.passedOver };
        }
        const evidence = answerEvidence(log.given, services.db.select().from(receipts).all(), kinds);
        if (!log.details.completed) throw new Error('This answer step did not finish.');
        if (!evidence.graded.some((r) => r.kind === kind)) throw new Error('The app wrote no ' + kind + ' receipt in this step.');
        const ungraded = evidence.ungraded.filter((a) => !allowUnreadable || !services.db.select().from(receipts).where(eq(receipts.attemptId, a.attemptId ?? '')).all().some((r) => r.kind === kind && r.grade === 'ungradable'));
        if (ungraded.length) throw new Error(ungraded.map((a) => a.reason).join(' | '));
        return object(answers[key]);
      });
    };
    // Record the actual saved attempt even if a route fails after storing it.
    const submit = async <T>(log: Ledger, route: string, payload: unknown, itemId: string, fromKey: boolean, needsReceipt: boolean): Promise<T> => {
      const before = new Set(services.db.select({ id: attempts.id }).from(attempts).all().map((a) => a.id));
      let error: string | undefined;
      try { return await call<T>('POST', route, payload); }
      catch (e) { error = message(e); throw e; }
      finally {
        const saved = services.db.select().from(attempts).all().filter((a) => !before.has(a.id));
        for (const a of saved) log.given.push({ itemId: a.itemId, attemptId: a.id, fromKey, needsReceipt, ...(error ? { error } : {}) });
        if (!saved.length) log.given.push({ itemId, attemptId: null, fromKey, needsReceipt, error: error ?? 'The app saved no answer.' });
      }
    };
    const gradeError = (log: Ledger, itemId: string, error: string) => {
      const last = log.given.findLast((a) => a.itemId === itemId);
      if (last) last.error = error;
      throw new Error(error);
    };
    /**
     * Starting a lesson has the app write the next one, and finishing it has the app look at the course plan. Both are
     * the app's normal work and cost AI calls this check has no use for (the next lesson is the largest call there
     * is). They are stopped as soon as they are queued, and are not counted as failures.
     */
    const unneeded: string[] = [];
    const stopUnneeded = (keep: (job: typeof generationJobs.$inferSelect) => boolean = () => false): void => {
      for (const job of services.db.select().from(generationJobs).all()) {
        if (!['lesson.generate', 'course.replan', 'course.levels'].includes(job.kind) || !['queued', 'running', 'paused'].includes(job.status) || job.refId === lesson.id || keep(job)) continue;
        services.jobs.cancel(job.id);
        ignored.add(job.id);
        unneeded.push(job.kind);
      }
    };
    const writeProjectBrief = async (): Promise<Record<string, unknown>> => {
      const meta = stamp(services.now());
      services.db.insert(exams).values({ ...meta, profileId, skillId: skill.id, levelId: lesson.levelId, mode: 'capstone', status: 'queued', run: 0 }).run();
      services.db.transaction((tx) => startExamRun(tx, meta.id, services.now()));
      services.jobs.enqueue({ kind: 'exam.generate', profileId, ref: { kind: 'exam', id: meta.id }, params: { skillId: skill.id }, priority: 1, reservedCalls: 6 });
      await settle();
      projectId = meta.id;
      const exam = services.db.select().from(exams).where(eq(exams.id, meta.id)).get()!;
      const written = exam.currentVersionId ? services.db.select().from(contentVersions).where(eq(contentVersions.id, exam.currentVersionId)).get() : undefined;
      if (exam.status !== 'ready' || written?.status !== 'published') throw new Error(exam.failure ?? 'The project brief was not published.');
      const capstone = (written.body as { capstone?: { deliverable?: { kind?: string; language?: string; tables_id?: string } } }).capstone;
      const kind = capstone?.deliverable?.kind ?? null;
      // A coding course's project should be a program. A brief in words is published all the same, and says the new kinds were not exercised.
      if (journey !== 'pictures' && kind !== 'code') r.notes.push(`The project brief asks for a hand-in of kind "${kind}", not a program, so a program project was not exercised by this run.`);
      return { deliverableKind: kind, deliverable: capstone?.deliverable, language: capstone?.deliverable?.language ?? null, tables: capstone?.deliverable?.tables_id ?? null, review: written.verification.review?.verdict ?? null };
    };
    const gradeProject = async (log: Ledger, examId: string, handIn: ProjectHandIn): Promise<void> => {
      const exam = services.db.select().from(exams).where(eq(exams.id, examId)).get();
      if (!exam?.currentVersionId) throw new Error('There is no project brief to answer.');
      const written = services.db.select().from(contentVersions).where(eq(contentVersions.id, exam.currentVersionId)).get()!;
      const level = services.db.select().from(levels).where(eq(levels.id, exam.levelId)).get()!;
      if (exam.status !== 'ready' || written.status !== 'published') throw new Error('The project brief was not published, so there is nothing to hand in.');
      const now = services.now();
      const attempt = stamp(now);
      const submission = stamp(now);
      // The route's own check that the hand-in is of the kind the brief asks for.
      const unfit = handInKindProblem(written.body as Parameters<typeof handInKindProblem>[0], handIn as Parameters<typeof handInKindProblem>[1]);
      if (unfit) throw new Error('The app would refuse this hand-in: ' + unfit);
      const parsed = readHandIn({ handIn });
      if (!parsed.ok) throw new Error('The app would refuse this hand-in: ' + parsed.error);
      const kept = storedHandIn(parsed.handIn);
      if (handIn.type === 'capstone_pictures') {
        const pictures = handInPictures(services.db, profileId, exam.id, handIn.image_ids, null);
        if (!pictures) throw new Error('The app would refuse these pictures: they do not belong to this project.');
        const problem = handInPicturesProblem(services, pictures);
        if (problem) throw new Error('The app would refuse these pictures: ' + problem);
      }
      services.db.transaction((tx) => {
        tx.insert(attempts).values({ id: attempt.id, createdAt: now, updatedAt: now, profileId, skillId: skill.id, lessonId: null, contentVersionId: exam.currentVersionId!, itemId: 'capstone', nodeKey: `capstone:${level.levelKey}`, context: 'capstone', response: kept, submittedAt: now }).run();
        if (handIn.type === 'capstone_pictures' && attachProjectPictures(tx, profileId, exam.id, handIn.image_ids, attempt.id, null, now) !== handIn.image_ids.length) throw new Error('A picture was no longer there to hand in.');
        tx.insert(capstoneSubmissions).values({ ...submission, profileId, skillId: skill.id, levelId: level.id, examId: exam.id, briefVersionId: exam.currentVersionId!, submissionRef: attempt.id, status: 'grading', receiptIds: [], score: null, passed: null, error: null }).run();
        clearProjectDraft(tx, exam.id, now);
      });
      clearReplacedPictures(services, profileId, exam.id, attempt.id);
      log.given.push({ itemId: 'capstone', attemptId: attempt.id, fromKey: false, needsReceipt: true });
      services.jobs.enqueue({ kind: 'capstone.grade', profileId, ref: { kind: 'exam', id: exam.id }, params: { submissionId: submission.id }, priority: 0, reservedCalls: projectHandInCalls(services, attempt.id) });
      r.notes.push('The project was handed in without the level exam having been passed: the hand-in was stored directly, the way the app\'s own route stores one, and the existing capstone.grade job was queued. The grading itself is the app\'s own.');
      try { await settle(); }
      finally {
        const sub = services.db.select().from(capstoneSubmissions).where(eq(capstoneSubmissions.examId, exam.id)).all().at(-1);
        log.details.submission = sub ? { id: sub.id, status: sub.status, score: sub.score, passed: sub.passed, error: sub.error } : null;
        const receipt = services.db.select().from(receipts).where(eq(receipts.attemptId, attempt.id)).all().at(-1);
        log.details.grade = receipt?.grade ?? null;
        log.details.couldNotBeReadReason = receipt?.ungradableReason ?? null;
        const jobs = services.db.select().from(generationJobs).all().filter((j) => j.kind === 'capstone.grade' && j.params.submissionId === submission.id);
        const taskIds = new Set(services.db.select().from(taskInstances).all().filter((t) => jobs.some((j) => j.id === t.jobId)).map((t) => t.id));
        const calls = services.db.select().from(aiCallLog).all().filter((c) => c.taskInstanceId !== null && taskIds.has(c.taskInstanceId));
        log.details.gradingCalls = calls.length;
        log.details.imageBlocksPerRequest = calls.map((c) => ({ callId: c.id, task: c.taskId, images: imageBlockCount(readCallBody(services.paths.callLogs, c.requestRef)) }));
        log.details.completed = sub?.status === 'graded' && !sub.error;
        if (sub?.error) {
          const given = log.given.find((a) => a.attemptId === sub.submissionRef);
          if (given) given.error = sub.error;
        }
      }
      if (!log.details.completed) throw new Error('The project grading job did not return a result.');
    };
    const takeUnitCheck = async (log: Ledger, checkId: string, missedStatement?: string, knowNothing = false): Promise<void> => {
      if (!checkId) throw new Error('There is no unit check to answer.');
      const stored = pretestItems(services.db, checkId);
      if (!stored) throw new Error('The stored unit questions are missing.');
      let dto = await call<UnitCheckDto>('GET', '/api/unit-checks/' + checkId);
      for (let i = 0; i < 40 && dto.status === 'ready'; i++) {
        if (dto.pendingError) gradeError(log, dto.question?.exercise.id ?? '', dto.pendingError);
        const item = stored.body.items.find((x) => x.exercise.id === dto.question?.exercise.id);
        const e = item?.exercise;
        if (!e) throw new Error('The unit check showed no next question.');
        const response = answerFromKey(e);
        // "I don't know" is marked by the app itself, so it costs no grading call.
        const idk = knowNothing || (missedStatement !== undefined && item?.target_id === missedStatement);
        if (!idk && !response) throw new Error('The unit question has no supported key.');
        dto = await submit(log, '/api/unit-checks/' + checkId + '/answer', idk ? { itemId: e.id, idk: true } : { itemId: e.id, response }, e.id, !idk, true);
        // Only the gap journey needs the lesson made for the miss. Other work started by the app is stopped.
        stopUnneeded((job) => {
          if (journey !== 'gap' || job.kind !== 'lesson.generate') return false;
          const writing = services.db.select().from(lessons).where(eq(lessons.id, job.refId)).get();
          return !!writing && services.db.select().from(levelGaps).where(eq(levelGaps.skillId, skill.id)).all().some((g) => g.status === 'planned' && g.nodeKeys.some((k) => writing.nodeKeys.includes(k)));
        });
      }
      if (dto.pendingError) gradeError(log, dto.question?.exercise.id ?? '', dto.pendingError);
      log.details.completed = dto.status === 'done';
      log.details.result = dto.result;
      if (dto.status !== 'done') throw new Error('The unit check did not end in 40 answers.');
      await settle();
    };
    let levelExamId = '';
    const writeLevelExam = async (): Promise<Record<string, unknown>> => {
      r.reached = 'direct exam writing job';
      r.notes.push('Exam readiness was bypassed for this check: directly created an exam record, called startExamRun, and enqueued the existing exam.generate job. No mastery, lessons or receipts were fabricated. The app performed its normal build, blind solve, review and publication.' + (journey === 'sitting' ? '' : ' Nobody sat or was graded on the exam.'));
      const level = services.db.select().from(levels).where(eq(levels.id, lesson.levelId)).get()!;
      if (!level.exam) throw new Error('First level has no exam plan.');
      const meta = stamp(services.now());
      levelExamId = meta.id;
      services.db.insert(exams).values({ ...meta, profileId, skillId: skill.id, levelId: level.id, mode: 'level_exam', status: 'queued', run: 0 }).run();
      services.db.transaction((tx) => startExamRun(tx, meta.id, services.now()));
      services.jobs.enqueue({ kind: 'exam.generate', profileId, ref: { kind: 'exam', id: meta.id }, params: { skillId: skill.id }, priority: 1, reservedCalls: 6 });
      await settle();
      const exam = services.db.select().from(exams).where(eq(exams.id, meta.id)).get()!;
      const written = exam.currentVersionId ? services.db.select().from(contentVersions).where(eq(contentVersions.id, exam.currentVersionId)).get() : undefined;
      if (exam.status !== 'ready' || written?.status !== 'published' || !written.verification.solve || !written.verification.review) throw new Error(exam.failure ?? 'Exam was not published after blind solve and review.');
      r.features = { ...object(r.features), examId: exam.id, versionId: written.id, verification: written.verification };
      if (journey === 'strokes') {
        // Whether the exam asks for a character is the builder's choice; it is recorded, and its absence is not a failure.
        const items = ((written.body as { exercises?: { id: string; type: string }[] }).exercises ?? []).filter((e) => e.type === 'handwriting_stroke');
        r.features = { ...object(r.features), examStrokeItems: items.map((e) => e.id) };
        if (!items.length) r.notes.push('The published exam asks for no character to be written. A stroke-order item in an exam was therefore not exercised by this run.');
      }
      r.reached = 'exam published after blind solve and review';
      return { examId: exam.id, versionId: written.id, verification: written.verification };
    };
    if (journey === 'sitting') await step('write the level exam', writeLevelExam);
    else if (journey === 'exam' || journey === 'strokes') await writeLevelExam();
    if (journey === 'sitting') {
      const log: Ledger = { given: [], passedOver: [], details: {} };
      const choices: SittingChoice[] = [];
      const evidence: Record<string, unknown> = { completed: false };
      let sittingId = '';
      let expectedGradingCalls = 0;
      const record = () => {
        r.features = { ...object(r.features), sitting: { ...evidence, ...sittingAnswerEvidence(log.given, services.db.select().from(receipts).all(), choices) } };
      };
      r.notes.push('The harness answers each exam question once. It copies a stored key, or the same question\'s model answer or blind solver answer. Model and blind solver answers are not counted as keys. A worked problem\'s key is its final answer only, so it is given with the blind solver\'s working for that question (source "key_with_working"), or by itself when there is none ("final_answer_only", which the graders may fairly mark down). Sound and picture questions use their written stand-in when present; a question with no typed stand-in gets "I don\'t know". No sound, picture or stroke input is made up.');
      await step('start the level exam sitting', async () => {
        const exam = services.db.select().from(exams).where(eq(exams.id, levelExamId)).get();
        const written = exam?.currentVersionId ? services.db.select().from(contentVersions).where(eq(contentVersions.id, exam.currentVersionId)).get() : undefined;
        if (exam?.status !== 'ready' || written?.status !== 'published' || !written.verification.solve || !written.verification.review) throw new Error('There is no published and checked exam to sit.');
        const body = written.body as ExamBody;
        if (body.mode !== 'level_exam') throw new Error('The published content is not a level exam.');
        const questions = sittingQuestions(body);
        evidence.questions = questions.items.length;
        evidence.questionTypes = questions.byType;
        const level = services.db.select().from(levels).where(eq(levels.id, exam.levelId)).get()!;
        const route = path + '/levels/' + encodeURIComponent(level.levelKey) + '/exam/start';
        evidence.startRequest = { method: 'POST', path: route };
        const view = await call<ExamSittingDto>('POST', route);
        sittingId = view.id;
        evidence.id = sittingId;
        evidence.startedThroughRoute = true;
        r.notes.push('The sitting started through POST ' + route + '. The published unused exam was ready. No sitting-start check was bypassed.');
        if (view.status !== 'open' || view.total !== questions.items.length) throw new Error('The route did not open a sitting with the written questions.');
        return { id: view.id, status: view.status, total: view.total };
      });
      record();
      // A failed answer must not stop later questions, the hand-in or the result check.
      const written = services.db.select().from(contentVersions).where(eq(contentVersions.ownerId, levelExamId)).all().find((v) => v.status === 'published');
      const body = written?.body as ExamBody | undefined;
      for (const slot of body ? sittingQuestions(body).items : []) {
        await step('answer exam question ' + slot.id, async () => {
          if (!sittingId) throw new Error('The sitting did not start.');
          const plan = sittingAnswer(slot, body!.exercises, written!.verification.solve?.resolutions ?? []);
          const { slotId, itemId, type, answerType, source, form } = plan;
          let view = await call<ExamSittingDto>('GET', '/api/exams/' + sittingId);
          if (view.question?.exercise.id !== slot.id) throw new Error('The route is not asking this question.');
          if (plan.chooseStandIn) {
            view = await call<ExamSittingDto>('POST', '/api/exams/' + sittingId + '/stand-in', { itemId: slot.id });
            if (view.question?.exercise.id !== itemId) throw new Error('The route did not switch to the written stand-in.');
          }
          const payload = { itemId, ...(plan.response ? { response: plan.response } : { idk: true }) };
          try {
            view = await submit<ExamSittingDto>(log, '/api/exams/' + sittingId + '/answer', payload, itemId, source === 'key', true);
          } catch (e) {
            // The app would not take this answer. An exam takes answers only for the question on screen, so the question is
            // answered "I don't know" (marked by the app itself, at no call) and the rest can still be sat and graded.
            // The step stays failed.
            r.notes.push('The app refused the answer to exam question ' + slot.id + ' (' + message(e) + '). It was answered "I don\'t know" instead, so that the rest of the exam could be sat.');
            await submit<ExamSittingDto>(log, '/api/exams/' + sittingId + '/answer', { itemId, idk: true }, itemId, false, true).catch(() => undefined);
            choices.push({ slotId, itemId, type, answerType, source: 'idk', form: 'idk' });
            throw e;
          }
          choices.push({ slotId, itemId, type, answerType, source, form });
          stopUnneeded();
          if (view.question?.exercise.id === itemId) throw new Error('The answer did not move the sitting to the next question.');
          expectedGradingCalls += plan.gradingCalls;
          return { slotId, itemId, type, answerType, source, form };
        });
        record();
      }
      await step('hand in the level exam', async () => {
        if (!sittingId) throw new Error('The sitting did not start.');
        // Handing in starts the grading, which is the costly part: up to two readings of every written answer. The job's
        // own hold is against the app's daily allowance, not this run's limit, so the run's limit is checked here: a
        // grading that would be cut off half-way is not started at all.
        evidence.expectedGradingCalls = expectedGradingCalls;
        const room = counter.limit - counter.used;
        if (expectedGradingCalls > room) throw new Error('Grading this exam needs about ' + expectedGradingCalls + ' calls and this run has ' + room + ' left under its limit. Nothing was handed in, so no grading was paid for. Run it again with a higher --max-calls.');
        const view = await call<ExamSittingDto>('POST', '/api/exams/' + sittingId + '/submit');
        evidence.handedIn = view.endedBy === 'learner' && ['grading', 'graded'].includes(view.status);
        stopUnneeded();
        if (!evidence.handedIn) throw new Error('The route did not accept the hand-in.');
        return { status: view.status, endedBy: view.endedBy };
      });
      record();
      await step('read the graded level exam', async () => {
        if (!sittingId) throw new Error('The sitting did not start.');
        try {
          try { await settle(); }
          catch (e) {
            // Grading stopped. The app's own way on is "check it again", which keeps every reading that is in and pays only
            // for what is left. It is tried once.
            const stuck = await call<ExamSittingDto>('GET', '/api/exams/' + sittingId).catch(() => null);
            if (stuck?.status === 'graded' || evidence.handedIn !== true) throw e;
            r.notes.push('Grading stopped once (' + message(e) + '). The harness asked for it again through the app\'s own route, which keeps the readings that were in.');
            for (const job of services.db.select().from(generationJobs).all()) if (job.kind === 'exam.grade' && ['failed', 'cancelled'].includes(job.status)) ignored.add(job.id);
            await call('POST', '/api/exams/' + sittingId + '/regrade');
            await settle();
          }
        } finally {
          stopUnneeded();
          const view = await call<ExamSittingDto>('GET', '/api/exams/' + sittingId).catch(() => null);
          // (If even this read fails, the error that came first is the one reported.)
          if (view) {
          const row = services.db.select().from(examAttempts).where(eq(examAttempts.id, sittingId)).get()!;
          const jobs = services.db.select().from(generationJobs).all().filter((j) => j.kind === 'exam.grade' && j.params.attemptId === sittingId);
          const grading = sittingGradingEvidence(jobs.map((j) => ({ id: j.id, status: j.status, error: j.error, reservedCalls: j.reservedCalls, usedCalls: j.usedCalls })),
            services.db.select().from(taskInstances).all(), services.db.select().from(aiCallLog).all());
          evidence.status = view.status;
          evidence.error = row.error;
          evidence.passed = row.passed;
          evidence.result = view.result;
          evidence.scoreNumbers = sittingScoreNumbers(view);
          evidence.gradingCalls = grading.gradingCalls;
          evidence.gradingRepairCalls = grading.repairCalls;
          evidence.expectedGradingCalls = expectedGradingCalls;
          if (grading.repairCalls) r.notes.push(grading.repairCalls + ' grading call(s) were repairs of a reply. The app allows those beyond what the job reserved.');
          if (grading.gradingCalls - grading.repairCalls !== expectedGradingCalls) r.notes.push('Grading made ' + (grading.gradingCalls - grading.repairCalls) + ' first readings where ' + expectedGradingCalls + ' were expected from the answers given (a second reading is skipped when the first settles the grade).');
          evidence.gradingJobs = grading.gradingJobs;
          evidence.withinReservation = grading.withinReservation;
          evidence.completed = evidence.handedIn === true && row.submittedAt !== null && row.endedBy === 'learner' && view.status === 'graded' && !!view.result && !row.error && jobs.length > 0 && jobs.every((j) => j.status === 'succeeded' && !j.error);
          record();
          if (object(evidence.scoreNumbers).found) r.notes.push('The result view sent to the browser holds numbers that read as scores or percentages: an exam\'s result page states points out of 100 beside its pass mark, by design. The report keeps their paths and exact values under sitting.scoreNumbers. The app was not changed.');
          }
        }
        const answers = sittingAnswerEvidence(log.given, services.db.select().from(receipts).all(), choices);
        if (!evidence.completed) throw new Error('The sitting was not handed in and graded with no error.');
        if (log.given.length !== evidence.questions || !answers.allHaveExamReceipts || answers.graded.filter((r) => r.kind === 'exam').length !== evidence.questions) throw new Error('Every exam answer must have its own exam receipt.');
        if (!evidence.withinReservation) throw new Error('The grading job made more first readings than it reserved.');
        // An answer the grader could not read has a receipt and proves nothing: the result is then held back.
        if (answers.ungradedCount) throw new Error(answers.ungradedCount + ' answer(s) could not be graded: ' + answers.ungraded.map((a) => a.reason).join(' | '));
        return { completed: true, gradingCalls: evidence.gradingCalls, withinReservation: true };
      });
      record();
      if (unneeded.length) r.notes.push('Work this check has no use for was stopped: ' + unneeded.join(', ') + '. A call already on its way is counted.');
      if (failed.length) throw new Error(failed.join(' | '));
      r.reached = 'exam sitting handed in and graded';
    }
    if (journey === 'learner' || journey === 'answers') {
      const answering = journey === 'answers';
      let probeId = '';
      let checkId = '';


      if (answering) r.features = { ...object(r.features), answers };
      const levelNodes = s.db.select().from(nodes).where(eq(nodes.levelId, lesson.levelId)).all().sort((a, b) => a.order - b.order);
      r.notes.push('The learner steps start work directly, as the exam journey does: a suggestion is made by the app\'s own `proposeChange`; a written check is planned on two concepts of the first level without the learner having studied them (`choosePair` and the two-week rule are bypassed); a unit check is made for a later unit without a lesson under way; a project brief is written without the level exam having been passed. No receipts or mastery were fabricated. Each piece of content then went through the app\'s normal writing, checks, blind solve and review. ' + (answering ? 'The answers are taken through the app routes below.' : 'Nobody answered any of it.'));

      await step('profile summary and a worded suggestion', async () => {
        const form = await call<{ form: { formatItems: { id: string }[] } }>('GET', '/api/learning-profile');
        const intake = { goals: 'Write small programs for my own data at work.', drivers: ['work'], goal_orientation: 'mastery', daily_minutes: 30, focus_minutes: 25, tone: 'neutral', format_items: Object.fromEntries(form.form.formatItems.map((i) => [i.id, 3])), structure: 'guided', big_picture_first: true, momentum_lines: false, accommodations: [] };
        await call('POST', '/api/learning-profile/intake', { intake });
        await settle();
        const line = 'In 12 study sessions, answers in the last third of a session went less well than in the first third.';
        const made = services.db.transaction((tx) => proposeChange(tx, profileId, { field: 'session_minutes', from: 'as_stated', to: '15', basis: { kind: 'session_shape', line } }, services.now()));
        if (!made) throw new Error('The app made no suggestion to word.');
        await call('GET', '/api/learning-profile');
        await settle();
        const page = await call<{ summary: { state: string }; proposals: { wording: { headline: string; what_changes_md?: string } | null }[] }>('GET', '/api/learning-profile');
        const row = services.db.select().from(adaptations).where(eq(adaptations.profileId, profileId)).all()[0];
        const state = (row?.wording as { state?: string } | null)?.state ?? null;
        if (state !== 'written' || !page.proposals[0]?.wording) throw new Error(`The suggestion was not worded: its state is ${state ?? 'none'}.`);
        return { summaryState: page.summary.state, wordingState: state, wording: page.proposals[0].wording };
      });

      await step('a reply to a "That is not right" note', async () => {
        const traitId = 'session_shape';
        const note = 'Short sessions suit me better than this card says.';
        r.notes.push('The harness left this made-up note on the session length card: "' + note + '". The step needs the app\'s own reply and an ended job. Engine words refused by the checks are a finding, not a failed step: the app\'s reply stands by design.');
        await call('POST', '/api/learning-profile/traits/' + traitId + '/note', { note });
        await services.jobs.idle();
        const page = await call<HowYouLearnDto>('GET', '/api/learning-profile');
        const evidence = noteReplyEvidence(page, traitId);
        const jobs = services.db.select().from(generationJobs).all().filter((j) => j.kind === 'profile.reply');
        const replyTasks = new Set(services.db.select().from(taskInstances).all().filter((t) => jobs.some((j) => j.id === t.jobId)).map((t) => t.id));
        const calls = services.db.select().from(aiCallLog).orderBy(asc(aiCallLog.createdAt), asc(aiCallLog.id)).all().filter((c) => c.taskInstanceId !== null && replyTasks.has(c.taskInstanceId));
        for (const job of jobs) if (['failed', 'cancelled'].includes(job.status)) ignored.add(job.id);
        const engineWritten = evidence.reply?.engine !== null && evidence.reply?.engine !== undefined;
        const result = { ...evidence, engineWritten, reason: noteWordingFinding(engineWritten, calls),
          jobs: jobs.map((j) => ({ id: j.id, status: j.status, error: j.error })),
          calls: calls.map((c) => ({ id: c.id, status: c.status, error: c.error })) };
        found[r.reached] = result;
        if (!evidence.reply?.lines.length || !jobs.length || jobs.some((j) => !['succeeded', 'failed', 'cancelled'].includes(j.status))) throw new Error('The app\'s reply is missing or its job has not ended.');
        if (!engineWritten) r.notes.push('The reply to the note has the app\'s own lines only. ' + result.reason);
        // The step is about the engine wording a reply. If no reply of its came back at all, that was not exercised.
        if (!engineWritten && !calls.some((c) => c.status === 'ok' || c.status === 'invalid_output')) throw new Error('The engine did not answer for the reply to the note, so its wording was not exercised. The app\'s own reply stands.');
        return result;
      });

      await step('a written "Need more information" check', async () => {
        const pool = levelNodes.filter((n) => n.kind !== 'fact');
        const first = pool.find((a) => pool.some((b) => b.nodeKey !== a.nodeKey && b.kind === a.kind));
        const second = first && pool.find((b) => b.nodeKey !== first.nodeKey && b.kind === first.kind);
        if (!first || !second) throw new Error('The first level has no two concepts of one kind that are not facts.');
        const meta = stamp(services.now());
        services.db.insert(profileProbes).values({ ...meta, profileId, skillId: skill.id, traitId: 'feedback_style', design: designFor([first.nodeKey, second.nodeKey], meta.id), status: 'writing', currentVersionId: null, failure: null, seed: meta.id }).run();
        // The app's own figure: a writing, a blind solve and a review, twice at most, and a second review of a corrected copy.
        services.jobs.enqueue({ kind: 'profile.probe', profileId, ref: { kind: 'probe', id: meta.id }, params: {}, priority: 5, reservedCalls: 8 });
        await settle();
        probeId = meta.id;
        const probe = services.db.select().from(profileProbes).where(eq(profileProbes.id, meta.id)).get()!;
        const versions = services.db.select().from(contentVersions).where(eq(contentVersions.ownerId, meta.id)).all();
        const rejected = versions.filter((v) => v.status === 'rejected').map((v) => v.verification.rejected);
        if (probe.status !== 'ready') throw new Error(`The check was not offered: ${probe.status}; ${probe.failure ?? 'no reason recorded'}; rejected writings: ${JSON.stringify(rejected)}`);
        const stored = versions.find((v) => v.id === probe.currentVersionId)!.body as { probe: { intro_md: string }; exercises: { id: string; type: string; difficulty: number; prompt_md: string; hints: unknown[]; explanation_md: string }[] };
        return { concepts: [first.nodeKey, second.nodeKey], kind: first.kind, writings: versions.length, rejected, intro: stored.probe.intro_md, exercises: stored.exercises.map((e) => ({ id: e.id, type: e.type, difficulty: e.difficulty, prompt: e.prompt_md, hints: e.hints.length, workedSolutionChars: e.explanation_md.length })) };
      });

      await step('the questions of a quick check before a unit', async () => {
        const later = services.db.select().from(units).where(eq(units.levelId, lesson.levelId)).all().sort((a, b) => a.order - b.order).filter((u) => u.id !== lesson.unitId);
        let unit = later.find((u) => unitTargets(services.db, skill.id, u.id).length > 0);
        let targets = unit ? unitTargets(services.db, skill.id, unit.id) : [];
        let chosenBy = 'the app\'s own rule';
        if (!unit) {
          // No later unit of the first level has a concept the rule would ask about. The first two concepts of the next unit are asked about instead.
          unit = later[0];
          targets = unit ? levelNodes.filter((n) => n.unitId === unit!.id).slice(0, 2).map((n) => n.nodeKey) : [];
          chosenBy = 'this check (the app\'s rule found nothing to ask in any later unit of the first level)';
        }
        if (!unit || !targets.length) throw new Error('The first level has no second unit with concepts to ask about.');
        const check = services.db.transaction((tx) => createUnitCheck(tx, { skillId: skill.id, unitId: unit!.id }, profileId, targets, services.now()));
        services.jobs.enqueue({ kind: 'placement.pretest', profileId, ref: { kind: 'unit_check', id: check.id }, params: { skillId: skill.id }, priority: 1, reservedCalls: 9 });
        await settle();
        checkId = check.id;
        const after = services.db.select().from(unitChecks).where(eq(unitChecks.id, check.id)).get()!;
        const items = pretestItems(services.db, check.id);
        if (after.status !== 'ready' || !items) throw new Error(`The check's questions were not published: ${after.status}.`);
        const asked = (items.body as unknown as { items?: { target_id?: string; exercise?: { type: string; prompt_md: string } }[] }).items ?? [];
        return { unit: unit.title, targets, targetsChosenBy: chosenBy, questions: asked.map((i) => ({ concept: i.target_id ?? null, type: i.exercise?.type ?? null, prompt: i.exercise?.prompt_md ?? null })), questionsKept: asked.length, of: targets.length };
      });

      await step('a project brief', writeProjectBrief);
      if (answering) {
        r.notes.push('The harness reads answers from the stored model answers and keys. It gives 70 for every how-sure pick. It gives a wrong first answer to each written-check practice problem, then the key, so both kinds of help are met. The written check is taken before any review sitting opens. The clock then moves forward four days for a review sitting with a 240-minute allowance, so every due card can fit. No start limits are changed.');
        r.notes.push('Step-by-step practice problems, "which method fits" and a mistake put right in words are answered with fixed Demo wording, not from a key: a real lesson will mostly mark those wrong. A practice answer that is not taken as right is not sent again; the answer is asked for. Work the app starts by itself and this check has no use for (the next lesson, a look at the course plan) is stopped as soon as it is queued.');
        r.notes.push('The lesson bot makes up predictions and practice text. For code exercises it copies the reference solution and supplies a test result from the test helper; it does not run that learner answer. Publication still uses the real browser sandbox. Any lesson step passed over is listed below with the app message.');
        const takeLesson = async (log: Ledger, route: string, stored: LessonOutput, probe = false): Promise<void> => {
          let dto = await call<LessonPlayDto | ProbePlayDto>('POST', route + '/start', probe ? { mode: 'standard' } : {});
          stopUnneeded();
          const visits = new Map<string, number>();
          let actions = 0;
          for (; actions < 300 && !dto.view?.completed; actions++) {
            const view = dto.view?.steps.at(-1);
            if (!view) throw new Error('The app showed no next step.');
            if (view.type === 'verify' && view.gradingError) gradeError(log, view.exercise.id, view.gradingError);
            const count = (visits.get(view.id) ?? 0) + 1;
            visits.set(view.id, count);
            let action: LessonAction;
            let fromKey = false;
            try {
              action = botAction(view, stored);
              // A practice answer that was not taken as right is not sent again: each sending can be a paid grading call.
              // The learner's own way on is "Just tell me". (In a written check the first try is the wrong one on purpose.)
              if (view.type === 'exercise' && action.type === 'answer' && view.attempts.length >= (probe ? 2 : 1)) {
                action = { type: 'tell' };
                log.passedOver.push({ stepId: view.id, reason: 'The key was not taken as a right answer, so the answer was asked for.', action: 'tell', accepted: true });
              }
              if ((view.type === 'verify' && view.phase === 'answer') || (view.type === 'exercise' && action.type === 'answer')) {
                const e = stored.exercises.find((e) => e.id === view.exercise.id);
                if (!e) throw new Error('The stored question is missing.');
                const keyed = answerFromKey(e);
                if (probe && view.type === 'exercise' && view.attempts.length === 0) action = { type: 'answer', response: wrongProbeAnswer(e) };
                else if (keyed) { action = { type: 'answer', response: keyed }; fromKey = true; }
                else if (e.type === 'code' || e.type === 'sql') fromKey = true;
                else if (view.type === 'verify') throw new Error('The harness has no stored key it can use for this question.');
              }
              // A step-by-step practice run can hold a dozen worked steps and six problems; nothing else needs many actions.
              if (count > (view.type === 'ladder' ? 60 : 8)) throw new Error('The harness could not finish this step in ' + (count - 1) + ' actions.');
              dto = action.type === 'answer'
                ? await submit(log, route + '/act', { action }, 'exercise' in view ? view.exercise.id : view.id, fromKey, view.type === 'verify')
                : await call('POST', route + '/act', { action });
            } catch (e) {
              const reason = message(e);
              let moved = false;
              // A refusal gets the same two ways out a learner has. Neither changes the app rules.
              for (const type of ['tell', 'continue'] as const) {
                try {
                  dto = await call('POST', route + '/act', { action: { type } });
                  log.passedOver.push({ stepId: view.id, reason, action: type, accepted: true });
                  r.notes.push('Lesson/check step ' + view.id + ' used ' + type + ' to pass it over: ' + reason);
                  moved = true;
                  break;
                } catch (fallback) {
                  log.passedOver.push({ stepId: view.id, reason: message(fallback), action: type, accepted: false });
                  r.notes.push('The app refused ' + type + ' at lesson/check step ' + view.id + ': ' + message(fallback));
                }
              }
              if (!moved) throw new Error('The step could not be passed: ' + reason);
            }
          }
          stopUnneeded();
          log.details.actions = actions;
          log.details.completed = dto.view?.completed === true;
          if (!dto.view?.completed) throw new Error('The lesson or check did not end in 300 actions.');
          await settle();
        };

        await answerStep('lesson', 'take the first lesson', async (log) => {
          await takeLesson(log, '/api/lessons/' + lesson.id, body);
          log.details.stoppedUnneededJobs = unneeded.length;
          if (services.db.select().from(lessons).where(eq(lessons.id, lesson.id)).get()?.status !== 'done') throw new Error('The lesson was not marked done.');
        });
        await answerStep('probe', 'take the written check', async (log) => {
          const probe = services.db.select().from(profileProbes).where(eq(profileProbes.id, probeId)).get();
          if (!probe?.currentVersionId) throw new Error('There is no written check to answer.');
          const stored = services.db.select().from(contentVersions).where(eq(contentVersions.id, probe.currentVersionId)).get()!.body as LessonOutput;
          try { await takeLesson(log, '/api/probes/' + probe.id, stored, true); }
          finally {
            const after = services.db.select().from(profileProbes).where(eq(profileProbes.id, probe.id)).get()!;
            log.details.outcomes = after.outcomes;
            log.details.counted = after.outcomeAt !== null;
          }
          if (log.details.counted !== true) throw new Error('The written check ended without counting both kinds of help.');
        });
        await answerStep('reviews', 'take the lesson reviews', async (log) => {
          services.clock.offsetMs += 4 * 86_400_000;
          log.details.clockMovedDays = 4;
          let sitting = await call<ReviewPlayDto>('POST', '/api/reviews/start', { mode: 'standard', minutes: 240 });
          log.details.sittingId = sitting.id;
          log.details.cards = sitting.view.total;
          let borrowed = 0;
          let blindSolved = 0;
          try {
            if (!sitting.view.total) throw new Error('The lesson has no reviews due after four days.');
            for (let i = 0; i < 300 && sitting.view.current; i++) {
              const view = sitting.view.current;
              const row = services.db.select().from(reviewSessions).where(eq(reviewSessions.id, sitting.id)).get()!;
              const ctx = contextOf(services.db, row);
              const current = currentReviewItem(ctx, stateOf(row, ctx));
              if (!current) throw new Error('The stored review card is missing.');
              if (view.gradingError) gradeError(log, current.card.itemId, view.gradingError);
              const route = '/api/reviews/' + sitting.id + '/act';
              if (view.phase === 'answer') {
                const e = entryExercise(current.card, current.entry);
                const version = services.db.select().from(contentVersions).where(eq(contentVersions.id, current.card.contentVersionId)).get()!;
                const stored = version.body as LessonOutput;
                // The answer the blind solver gave to this very question when the lesson was checked. The reviewer judged it
                // against the rubric before the lesson was published, so it is what a learner who knows the material would say.
                const solved = version.verification.solve?.resolutions.find((x) => x.item_id === current.card.itemId)?.my_answer_md ?? null;
                const model = stored.exercises.find((x) => x.node_id === current.card.nodeKey && (x.type === 'free_recall' || x.type === 'free_response'));
                const key = e ? answerFromKey(e) : model ? answerFromKey(model) : null;
                let action: unknown;
                let fromKey = true;
                // The sitting's own record says whether this is the review itself (1) or the card asked again after a miss.
                if (current.entry.attemptNo > 1 && !e && !current.variant) {
                  // A card that comes back in the same sitting was not taken as recalled. It is answered "I don't know" (an
                  // empty answer, which the app marks itself) and never sent to a grader a second time.
                  fromKey = false;
                  action = { type: 'answer', text: '' };
                  r.notes.push('Review ' + current.entry.id + ' was asked again in the sitting and answered "I don\'t know".');
                } else if (current.variant) action = { type: 'answer', text: String(current.variant.answer.value) };
                else if (e && key) action = { type: 'respond', response: key };
                else if (!e && solved) {
                  fromKey = false;
                  blindSolved++;
                  action = { type: 'answer', text: solved };
                }
                else if (key && 'text' in key) {
                  // A review question of its own has a rubric and no written key. The model answer of a question from memory on the
                  // same concept is the nearest thing there is; it answers a different question, so it is not counted as a key.
                  fromKey = false;
                  borrowed++;
                  action = { type: 'answer', text: key.text };
                }
                else if (!e) {
                  fromKey = false;
                  action = { type: 'answer', text: current.card.reteach_md ?? 'I can explain the idea and use it in a small example.' };
                  r.notes.push('Review ' + current.entry.id + ' has no stored model answer. The harness used ' + (current.card.reteach_md !== null ? 'the stored lesson explanation.' : 'a fixed sentence.'));
                } else throw new Error('The harness cannot answer this kind of review card from its key.');
                sitting = await submit(log, route, { action }, current.card.itemId, fromKey, true);
              } else sitting = await call('POST', route, { action: view.phase === 'confidence' ? { type: 'confidence', value: 70 } : { type: 'continue' } });
            }
            log.details.completed = !sitting.view.current && sitting.ended;
            log.details.answeredWithAnotherQuestionsModelAnswer = borrowed;
            log.details.answeredWithTheBlindSolversAnswer = blindSolved;
            if (blindSolved) r.notes.push(blindSolved + ' review question(s) have a rubric and no written key. Each was answered with the answer the blind solver gave to that same question when the lesson was checked. It is not counted as an answer from a key.');
            if (borrowed) r.notes.push(borrowed + ' review question(s) had no written key and were answered with the model answer of a question from memory on the same concept. A grade below full on those says little.');
            if (!log.details.completed) throw new Error('The review sitting did not end in 300 actions.');
          } finally { await call('POST', '/api/reviews/' + sitting.id + '/end'); }
          await settle();
        });
        await answerStep('pretest', 'take the quick unit check', async (log) => {
          await takeUnitCheck(log, checkId);
        });
        await answerStep('project', 'hand in the project', async (log) => {
          const exam = services.db.select().from(exams).where(eq(exams.id, projectId)).get();
          if (!exam?.currentVersionId) throw new Error('There is no project brief to answer.');
          const written = services.db.select().from(contentVersions).where(eq(contentVersions.id, exam.currentVersionId)).get()!;
          const kind = object(object(written.body).capstone).deliverable;
          const deliverable = object(kind);
          const program = 'def summarize(values):\n    if not values:\n        return {"count": 0, "total": 0, "average": 0}\n    total = sum(values)\n    return {"count": len(values), "total": total, "average": total / len(values)}\n\nif __name__ == "__main__":\n    print(summarize([4, 7, 9]))\n';
          const text = 'I made a small example, checked the starting values, and worked through the result one step at a time. I compared the result with what I expected and explained how the method uses the main ideas of this level. I would test an empty input and a second ordinary input before using it for my own work.';
          if (exam.status !== 'ready' || written.status !== 'published') throw new Error('The project brief was not published, so there is nothing to hand in.');
          const language = typeof deliverable.language === 'string' ? deliverable.language : 'python';
          // A brief may ask for several named files (the first is the one that is run). The stand-in program goes in as that one file.
          const named = Array.isArray(deliverable.files) && typeof deliverable.files[0] === 'string' ? deliverable.files[0] : null;
          if (named) r.notes.push('The project brief asks for several files. The harness hands in one, "' + named + '", holding its stand-in program.');
          const handIn = deliverable.kind === 'code' && named ? { type: 'capstone_files', language, files: [{ name: named, content: program }], entry: named, run: null }
            : deliverable.kind === 'code' ? { type: 'capstone_code', language, code: program, run: null }
            : deliverable.kind === 'upload' ? { type: 'capstone_words', text } : { type: 'free_response', text };
          r.notes.push(deliverable.kind === 'code' ? 'The project hand-in is a fixed short Python program, made up by the harness. It is not tailored to the brief and was not run. Only a grading result is required.' : 'The project hand-in is a fixed paragraph made up by the harness. It is not tailored to the brief. Only a grading result is required.');
          log.details.deliverableKind = deliverable.kind;
          // The app takes a project only once its level's exam has been passed, and nobody sat that exam here. So the
          // hand-in is stored the way the app's own route stores one, and its grading job is queued directly.
          await gradeProject(log, projectId, handIn as ProjectHandIn);
        });

      }
      if (failed.length) throw new Error(failed.join(' | '));
      r.reached = answering ? 'lesson, reviews, written check, unit check and project answered and graded' : 'suggestion worded; check, unit check and project brief published';
    }
    if (journey === 'gap') {
      let checkId = '';
      let statementId = '';
      let unitId = '';
      const gap: Record<string, unknown> = {};
      r.features = { ...object(r.features), gap, answers };
      r.notes.push('When the app has put a check beside the first lesson (it does for a course that starts above its lowest level, when the starting unit needs something from an earlier level), that check is the one taken, and nothing below is bypassed. Otherwise: the harness asks for a later unit\'s check without taking the first lesson. It bypasses the timing rule that needs a lesson under way, and that changes what the app\'s rule can pick: a statement is asked at a unit that still has its strand to teach, and with the first lesson not started every strand of the level counts as still ahead. So each later unit is tried in order and the first whose plan asks a statement is used. The statements and targets come only from unitCheckPlan, and createUnitCheck stores them as holdForUnitCheck does. Every question is answered with the app\'s "I don\'t know" button (idk: true), which the app marks itself: no answer goes to a grader, and the unit keeps its own lessons, so their place after the gap\'s lesson can be seen. No statement, receipt or gap is made up.');
      await step('questions about a gap below the level', async () => {
        const level = services.db.select().from(levels).where(eq(levels.id, lesson.levelId)).get()!;
        gap.statementsTakenForGranted = level.assumedPrerequisites ?? [];
        const levelUnits = services.db.select().from(units).where(eq(units.levelId, level.id)).all().sort((a, b) => a.order - b.order);
        // The app's own check beside the first lesson, when it made one: its questions are written by now.
        await settle();
        const beside = services.db.select().from(unitChecks).all().find((c) => c.skillId === skill.id && c.unitId === lesson.unitId && c.status === 'ready' && standsBeside(services.db, c));
        if (beside) {
          gap.madeBy = 'the app, beside the first lesson';
          unitId = lesson.unitId;
          checkId = beside.id;
          gap.asked = beside.assumed ?? [];
          gap.targets = beside.targets;
          gap.unit = { id: lesson.unitId, title: levelUnits.find((u) => u.id === lesson.unitId)?.title ?? null };
          const written = pretestItems(services.db, beside.id);
          // The first statement that still has a question: the review may have dropped one.
          const asked = (beside.assumed ?? []).find((a) => written?.body.items.some((i) => i.target_id === a.id));
          const item = written?.body.items.find((i) => i.target_id === asked?.id);
          gap.question = item ? { target: item.target_id, id: item.exercise.id, type: item.exercise.type, prompt: item.exercise.prompt_md } : null;
          if (!asked || !item) throw new Error('The check beside the first lesson has no question about an earlier level left.');
          statementId = asked.id;
          return { ...gap };
        }
        gap.madeBy = 'the harness, from the app\'s own plan for a later unit';
        const later = levelUnits.slice(levelUnits.findIndex((u) => u.id === lesson.unitId) + 1);
        if (!later.length) throw new Error('The starting level has no next unit to check.');
        // The first later unit whose check, by the app's own rule, asks about an earlier level.
        const next = later.find((u) => unitCheckPlan(services.db, skill.id, u.id).assumed.length > 0) ?? later[0]!;
        gap.unitsTried = later.slice(0, later.indexOf(next) + 1).map((u) => u.title);
        unitId = next.id;
        const plan = unitCheckPlan(services.db, skill.id, next.id);
        gap.asked = plan.assumed;
        gap.targets = plan.targets;
        gap.unit = { id: next.id, title: next.title };
        if (!plan.assumed.length) {
          const taken = (level.assumedPrerequisites ?? []).length;
          throw new Error(taken
            ? 'The level\'s map takes ' + taken + ' thing(s) for granted, but the app\'s rule asks about none of them at any later unit as things stand here (the first lesson was not started, placement showed nothing, and a statement is asked only where its strand is still to be taught).'
            : 'The level\'s map takes nothing for granted from an earlier level, so there is no statement to ask.');
        }
        statementId = plan.assumed[0]!.id;
        const check = services.db.transaction((tx) => createUnitCheck(tx, { skillId: skill.id, unitId: next.id }, profileId, plan.targets, services.now(), plan.assumed));
        checkId = check.id;
        services.jobs.enqueue({ kind: 'placement.pretest', profileId, ref: { kind: 'unit_check', id: check.id }, params: { skillId: skill.id }, priority: 1, reservedCalls: 9 });
        await settle();
        const stored = pretestItems(services.db, check.id);
        const item = stored?.body.items.find((i) => i.target_id === statementId);
        gap.question = item ? { target: item.target_id, id: item.exercise.id, type: item.exercise.type, prompt: item.exercise.prompt_md } : null;
        if (!item) {
          // Nothing is answered then: a check without that question cannot find the gap.
          statementId = '';
          throw new Error('The published check has no question for the earlier-level statement (the review may have dropped it).');
        }
        return { ...gap };
      });
      await answerStep('pretest', 'answer the gap check', async (log) => {
        if (!statementId) throw new Error('There is no earlier-level question to answer.');
        await takeUnitCheck(log, checkId, statementId, true);
      });
      await step('publish the lesson for the gap', async () => {
        await settle();
        const row = services.db.select().from(levelGaps).where(eq(levelGaps.checkId, checkId)).all().find((g) => g.assumedId === statementId);
        gap.row = row ? { id: row.id, status: row.status, reason: row.reason, nodeKeys: row.nodeKeys } : null;
        const jobs = services.db.select().from(generationJobs).all().filter((j) => j.kind === 'course.gap');
        gap.jobs = jobs.map((j) => ({ id: j.id, status: j.status, error: j.error }));
        if (!row) throw new Error('The app recorded no gap for the missed statement.');
        const earlier = services.db.select().from(levels).where(eq(levels.skillId, skill.id)).all().find((l) => l.levelKey === row.belowLevelKey);
        if (!earlier) throw new Error('The gap names no earlier level in the course.');
        const rows = services.db.select().from(nodes).where(eq(nodes.levelId, earlier.id)).all();
        gap.earlierMap = { level: earlier.levelKey, state: earlier.mapState, ...gapMapEvidence(rows, row.nodeKeys, earlier.assumedCover?.find((c) => c.id === statementId)?.node_ids ?? []) };
        const ordered = courseShape(services.db, skill.id).lessons;
        const own = ordered.filter((l) => l.unitId === unitId);
        const forGap = ordered.filter((l) => l.levelId === earlier.id && l.nodeKeys.some((k) => row.nodeKeys.includes(k)));
        const unitLevel = services.db.select().from(levels).where(eq(levels.id, lesson.levelId)).get()!;
        const published = (l: (typeof ordered)[number]): boolean => l.status === 'ready' && l.currentVersionId !== null && services.db.select().from(contentVersions).where(eq(contentVersions.id, l.currentVersionId)).get()?.status === 'published';
        // Only a unit that still has a lesson of its own gives an order to compare.
        const comparable = own.length > 0;
        const before = comparable && forGap.length > 0 && earlier.order < unitLevel.order && forGap.every((l) => own.every((u) => ordered.indexOf(l) < ordered.indexOf(u)));
        // The app's own word on it: the unit's lessons are not written while a lesson for the gap is still to be started.
        const held = own.map((u) => heldForGap(services.db, services.db.select().from(lessons).where(eq(lessons.id, u.id)).get()!));
        gap.lessons = forGap.map((l) => ({ id: l.id, title: l.title, status: l.status, place: ordered.indexOf(l), published: published(l) }));
        gap.unitLessonPlaces = own.map((l) => ({ id: l.id, place: ordered.indexOf(l), status: l.status }));
        gap.beforeUnitLessons = comparable ? before : 'not comparable: the unit has no lesson of its own left';
        gap.unitLessonsHeldForTheGap = held;
        if (!comparable) r.notes.push('The unit has no lesson of its own left, so there is no order to compare. That the gap\'s lesson comes first is not shown by this run.');
        // A gap that needs several lessons has only its first written now: the app writes each next one when the one before is started.
        if (forGap.length > 1) r.notes.push('The gap is gone over in ' + forGap.length + ' lessons. Only the first is written now; the app writes each of the others when the one before it is started.');
        if (!jobs.length || jobs.some((j) => j.status !== 'succeeded') || row.status !== 'planned') throw new Error('The earlier level was not mapped and planned for the gap.');
        if (!forGap.length || !published(forGap[0]!)) throw new Error('The first lesson for the gap was not published.');
        if (!comparable) throw new Error('The unit has no lesson of its own left to compare the order with.');
        if (!before || !held.every(Boolean)) throw new Error('The gap\'s lesson does not stand before the unit\'s own lessons, or the app does not hold the unit\'s lessons for it.');
        return { ...gap };
      });
      if (!failed.length) r.reached = 'gap found, earlier level mapped, its first lesson published and the unit\'s own lessons held behind it';
    }
    if (journey === 'pictures') {
      const pictures: Record<string, unknown> = {};
      r.features = { ...object(r.features), pictures, answers };
      r.notes.push('The harness starts the project brief directly, without passing the level exam, as learner does. Only a grading result is required. A grade of "could not be read" is kept with its reason and still counts as a result.');
      await step('a project brief for pictures', async () => {
        const brief = await writeProjectBrief();
        pictures.brief = brief;
        pictures.pictures_show_md = object(brief.deliverable).pictures_show_md ?? null;
        if (brief.deliverableKind !== 'upload') throw new Error('The project brief\'s deliverable is not upload: it chose ' + String(brief.deliverableKind) + '.');
        return brief;
      });
      await answerStep('project', 'hand in two pictures and grade them', async (log) => {
        const brief = object(pictures.brief);
        if (brief.deliverableKind !== 'upload') throw new Error('The project brief\'s deliverable is not upload.');
        const uploads: MediaUploadDto[] = [];
        pictures.uploads = uploads;
        const made = [chartPng(0), chartPng(1)];
        pictures.made = made.map((png) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20), bytes: png.byteLength }));
        r.notes.push('The harness made two 480 by 320 PNG pictures in code: plain bars of different heights on white paper. They are not tailored to the brief. The proposed note is made up too: "Two small bar charts made by the harness." The app\'s upload route takes a picture only for a project that can be handed in, which needs the level exam passed, and nobody sat that exam here. So each picture is given to the function that route calls once its own check has passed (`takeProjectPicture`): the picture is checked, stripped to its pixels and stored exactly as an uploaded one is.');
        for (const png of made) {
          const taken = await takeProjectPicture(services, { profileId, skillId: skill.id, examId: projectId }, new Uint8Array(png));
          if (!taken.ok) throw new Error('The app would not take the picture: ' + ('full' in taken ? taken.full : JSON.stringify(taken.refusal)));
          uploads.push(taken.picture);
        }
        try { await gradeProject(log, projectId, { type: 'capstone_pictures', image_ids: uploads.map((p) => p.id), note: 'Two small bar charts made by the harness.' }); }
        finally { pictures.result = log.details; }
        const counts = log.details.imageBlocksPerRequest as { images: number }[];
        pictures.twoPicturesInOneRequest = counts.length > 0 && counts.every((c) => c.images === 2);
        if (!pictures.twoPicturesInOneRequest) throw new Error('The stored grading requests do not each show two picture blocks together.');
      }, true);
      const grade = object(pictures.result).grade;
      if (grade === 'ungradable') r.notes.push('The grader could not read the pictures: ' + String(object(pictures.result).couldNotBeReadReason ?? 'no reason given') + ' With made-up pictures that is a possible result, and it is also what a broken picture path would give: it does not show that grading from pictures works.');
      if (!failed.length) r.reached = grade === 'ungradable' ? 'two pictures handed in together; the grader could not read them' : 'two pictures handed in together and graded';
    }
    if (failed.length) throw new Error(failed.join(' | '));
    if (journey === 'rewrite') {
      r.reached = 'report and rewrite';
      const report = await call<ReportDto>('POST', `/api/lessons/${lesson.id}/report`, { reason: 'unclear', note: 'Harness check: explain the first example more clearly and include one concrete contrast.', includeAnswer: false });
      await settle();
      const current = s.db.select().from(lessons).where(eq(lessons.id, lesson.id)).get()!;
      const updated = (await call<ReportDto[]>('GET', '/api/reports')).find((x) => x.id === report.id);
      r.features = { ...object(r.features), reportId: report.id, reportStatus: updated?.status, rewrite: updated?.rewrite, originalVersion: version.id, replacementVersion: current.currentVersionId };
      if (current.currentVersionId === version.id || updated?.status !== 'replaced' || updated.rewrite !== 'done') throw new Error('Report did not lead to a published replacement lesson and a closed report.');
      r.reached = 'rewrite published and report replaced';
    }
    r.status = 'passed';
  } catch (e) { r.error = message(e); }
  finally {
    const cleanupProblem = (e: unknown) => { r.status = 'failed'; r.error = [r.error, `Cleanup/evidence: ${message(e)}`].filter(Boolean).join('; '); };
    try { await browser?.close(); } catch (e) { cleanupProblem(e); }
    if (s) {
      try {
        r.features = { ...object(r.features), sandboxReports: browserReports, browserProblems };
        // Save the honest stopping state; drain aborted calls before reading their final usage.
        const jobsAtExit = s.db.select().from(generationJobs).all().map((j) => ({ id: j.id, kind: j.kind, status: j.status, stage: j.stage, progress: j.progress, error: j.error }));
        for (const job of s.db.select().from(generationJobs).all()) if (['queued', 'running', 'paused'].includes(job.status)) s.jobs.cancel(job.id);
        await s.jobs.idle();
        collect(s, r);
        r.state = { ...object(r.state), jobs: jobsAtExit };
      } catch (e) { cleanupProblem(e); }
      finally { try { s.close(); } catch (e) { cleanupProblem(e); } }
    }
    for (const server of servers.reverse()) {
      try { server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done())); } catch (e) { cleanupProblem(e); }
    }
    if (home) {
      try {
        const target = resolve(home);
        if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('pace-real-check-')) throw new Error('Unexpected temporary path; refusing removal.');
        rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch (e) { cleanupProblem(e); }
    }
    r.finishedAt = new Date().toISOString();
  }
  return r;
}
async function main(): Promise<void> {
  const o = parseArgs(process.argv.slice(2));
  console.log(o.only.map((j) => `${j}: fresh skill -> first lesson${j === 'sitting' ? ' -> direct exam writing job -> sit -> hand in -> grade (a real exam: about 10 calls to write it, then up to 2 for each written answer)' : j === 'exam' ? ' -> direct exam writing job' : j === 'rewrite' ? ' -> report -> rewrite' : ''}; estimated ${EXPECTED_CALLS[j]} calls`).join('\n'));
  console.log(`Estimated ${o.only.reduce((n, j) => n + EXPECTED_CALLS[j], 0)} calls before repairs/regeneration; run cap ${o.maxCalls}. Estimates are from Demo fixtures.`);
  if (!o.mock && !o.yes) { console.log('No calls made. Use --mock for Demo, or --yes for a real run using your Claude subscription.'); return; }
  process.env.PACE_FORCE_ADAPTER = o.mock ? 'mock' : 'claude_code';
  const counter = new CallCounter(o.maxCalls);
  const secrets: string[] = [];
  const run: RealCheckRun = { notice: o.mock ? 'Demo mode: no AI was called. This tests the harness only.' : 'Real engine: this run uses the owner Claude Code subscription.', schemaVersion: 1,
    engine: o.mock ? 'mock' : 'claude_code', startedAt: new Date().toISOString(), finishedAt: '', options: { only: o.only, stop: o.stop, maxCalls: o.maxCalls }, dispatches: 0, limitReached: false, journeys: [] };
  let stopped: string | null = null;
  for (const journey of o.only) {
    if (stopped) {
      const now = new Date().toISOString();
      run.journeys.push({ journey, subject: SUBJECTS[journey].request, status: 'not_run', startedAt: now, finishedAt: now, reached: 'not started',
        error: stopped, notes: [], calls: [], tasks: [], state: null, features: null, published: [], refused: [] });
      console.log(`${journey}: not_run; ${stopped}`);
      continue;
    }
    const result = await runJourney(journey, o, counter, secrets);
    run.journeys.push(result);
    console.log(redact(`${journey}: ${result.status}; ${result.calls.length} dispatches; ${result.reached}${result.error ? ` ; ${result.error}` : ''}`, secrets));
    if (counter.refused) stopped = counter.reason;
    else if (o.stop && result.status !== 'passed') stopped = '--stop: a previous journey failed.';
  }
  run.finishedAt = new Date().toISOString();
  run.dispatches = counter.used;
  run.limitReached = counter.refused > 0;
  mkdirSync(o.out, { recursive: true });
  const name = run.startedAt.replaceAll(':', '-').replace('.', '-');
  writeFileSync(join(o.out, `${name}.json`), serializeRealCheck(run, secrets), { flag: 'wx' });
  writeFileSync(join(o.out, `${name}.md`), renderRealCheck(run, secrets), { flag: 'wx' });
  console.log(`Report: ${join(o.out, `${name}.md`)}`);
  if (counter.refused) console.log(counter.reason);
  if (run.journeys.length !== o.only.length || run.journeys.some((j) => j.status !== 'passed')) process.exitCode = 1;
}
main().catch((e: unknown) => { console.error(message(e)); console.error(USAGE); process.exitCode = 1; });
