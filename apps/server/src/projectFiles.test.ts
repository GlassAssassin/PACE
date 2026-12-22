// A level's project handed in as several files, through the real routes.
//
// The brief: offered several files only in a language whose files can be run together, stored with
// the names it starts from, and refused when it asks for files that cannot be handed in. The
// hand-in: a few named files with one entry, held to fixed limits and to plain file names by code,
// refused in words before anything is stored or any AI call is reserved. Grading: two readings,
// each given every file whole, named and apart, out of exactly the two calls the job holds. The
// draft keeps every file. A hand-in is stored with its files, and export and import carry them.
// A project of one file, and a hand-in of one made before this part, are what they were.
import { afterEach, describe, expect, it } from 'vitest';
import { demoExam, demoGrade } from '@pace/ai';
import {
  PROJECT_DRAFT_FILES_TOTAL_MAX,
  PROJECT_FILE_MAX,
  PROJECT_FILES_MAX,
  PROJECT_FILES_TOTAL_MAX,
  projectFilesText,
  type CapstoneBody,
  type LevelCheckDto,
  type ProfileExportDto,
  type ProjectFiles,
  type SkillDetailDto,
} from '@pace/core';
import { and, attempts, capstoneSubmissions, contentVersions, engineConfig, eq, exams, generationJobs, nodes, receipts } from '@pace/db';
import type { MockFixture } from '@pace/ai';
import { FULL, makeBench, percentOf, type Bench, type LooseResponse } from './examTesting';

let b: Bench;
afterEach(() => b.close());

/** The sample builder, writing for a skill of this name: "several files" in a name is what switches several files on. */
const builderFor =
  (title: string): MockFixture =>
  (input) =>
    demoExam({ ...input, skill: { ...input?.skill, title } });
async function bench(title = 'Python programming in several files', fixtures: Record<string, MockFixture> = {}): Promise<void> {
  b = await makeBench({ fixtures: { 'exam.build': builderFor(title), ...fixtures } });
  b.services.db.update(engineConfig).set({ dailyCallCap: 5000 }).where(eq(engineConfig.id, 'default')).run();
}

const db = () => b.services.db;
const calls = (taskId: string) => b.mock.requests.filter((r) => r.taskId === taskId).length;
const sent = (taskId: string) => b.mock.requests.filter((r) => r.taskId === taskId).map((r) => JSON.parse(r.inputJson));
const level1 = async (skillId: string, profile?: string): Promise<LevelCheckDto> => (await (await b.call(`/api/skills/${skillId}/exams`, { profile })).json())[0];
const projectExam = () => db().select().from(exams).all().find((e) => e.mode === 'capstone')!;
const brief = (): CapstoneBody => db().select().from(contentVersions).where(eq(contentVersions.id, projectExam().currentVersionId!)).get()!.body as CapstoneBody;
const keep = (skillId: string, draft: unknown, profile?: string): Promise<LooseResponse> => b.post(`/api/skills/${skillId}/levels/L1/capstone/draft`, draft, profile);
const submit = (skillId: string, handIn: unknown, profile?: string): Promise<LooseResponse> => b.post(`/api/skills/${skillId}/levels/L1/capstone/submit`, { handIn }, profile);
const gradeJobs = () => db().select().from(generationJobs).all().filter((j) => j.kind === 'capstone.grade');
const subs = () => db().select().from(capstoneSubmissions).all();

/** The bench's first level mastered and its exam passed, so the project is on offer. */
async function examPassed(): Promise<SkillDetailDto> {
  const skill = await b.mastered();
  expect((await b.post(`/api/skills/${skill.id}/levels/L1/exam/prepare`)).status).toBe(200);
  await b.services.jobs.idle();
  let dto = await (await b.post(`/api/skills/${skill.id}/levels/L1/exam/start`)).json();
  while (dto.question) {
    const e = dto.question.exercise;
    const response = e.type === 'short_answer' ? { type: 'short_answer', text: 'Personalized' } : e.type === 'worked_problem' ? { type: 'worked_problem', text: 'ten percent first, then build up to it', final: percentOf(e.prompt_md) } : { type: e.type, text: FULL };
    dto = await (await b.post(`/api/exams/${dto.id}/answer`, { itemId: e.id, response })).json();
  }
  expect((await b.post(`/api/exams/${dto.id}/submit`)).status).toBe(200);
  await b.services.jobs.idle();
  expect((await b.call(`/api/exams/${dto.id}`)).status).toBe(200);
  return skill;
}
/** A level taught by writing code, with its project's brief asked for. */
async function asked(): Promise<SkillDetailDto> {
  const skill = await examPassed();
  db().update(nodes).set({ exerciseTypes: ['code', 'free_recall'] }).where(and(eq(nodes.skillId, skill.id), eq(nodes.nodeKey, 'n3'))).run();
  expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/prepare`)).status).toBe(200);
  await b.services.jobs.idle();
  return skill;
}
/** A project written and waiting. */
async function project(): Promise<SkillDetailDto> {
  const skill = await asked();
  expect((await level1(skill.id)).capstone.state).toBe('ready');
  return skill;
}

const MAIN = 'from stats import lowest, highest, average\n\nnumbers = [4, 9, 7]\nprint("lowest", lowest(numbers))\nprint("highest", highest(numbers))\nprint("average", average(numbers))\n';
const STATS = 'def lowest(xs):\n    return min(xs) if xs else None\n\ndef highest(xs):\n    return max(xs) if xs else None\n\ndef average(xs):\n    return sum(xs) / len(xs) if xs else None\n';
const files = (over: Partial<ProjectFiles> = {}): ProjectFiles => ({ type: 'capstone_files', language: 'python', files: [{ name: 'main.py', content: MAIN }, { name: 'stats.py', content: STATS }], entry: 'main.py', run: null, ...over });
const RUN = { outcome: 'finished' as const, stdout: 'lowest 4\nhighest 9\naverage 6.666666666666667\n', stderr: '', error: null, truncated: false };
/** A marker no prompt, brief or sample answer holds. */
const MARK = 'FILES-ONLY-HERON-4K';

describe('the brief of a project of several files', () => {
  it('is offered where the level is taught by code, written, reviewed and told to the page with the files it starts from', async () => {
    await bench();
    const skill = await project();
    // The builder was told which languages can be several files, with the limits, and that there are four of them here.
    const input = sent('exam.build').filter((i) => i.mode === 'capstone').at(-1);
    const code = input.deliverable_catalog.find((e: { kind: string }) => e.kind === 'code');
    expect(code.several_files).toMatchObject({ languages: ['python', 'javascript', 'typescript', 'html'], max_files: PROJECT_FILES_MAX, max_characters_all_files: PROJECT_FILES_TOTAL_MAX });
    // The stored brief names its files, and the question the graders will see says how it is handed in.
    expect(brief().capstone.deliverable).toMatchObject({ kind: 'code', language: 'python', files: ['main.py', 'stats.py'] });
    expect(brief().exercises[0]!.prompt_md).toContain('made of several files');
    // The reviewer was told it is several files and what code checked.
    const review = sent('content.verify').filter((i) => i.content_kind === 'capstone' && i.mode === 'review').at(-1);
    expect(review.tool_results.hand_in).toMatchObject({ kind: 'code', language: 'python', files_the_brief_starts_with: ['main.py', 'stats.py'], max_files: PROJECT_FILES_MAX });
    // The page is told the language and the files to start with, and has no draft yet.
    expect((await level1(skill.id)).capstone.brief!.handIn).toMatchObject({ kind: 'code', language: 'python', files: ['main.py', 'stats.py'], setupSql: null, draft: null });
  });

  it('is in the language its skill’s name gives, for each of the four that can be several files', async () => {
    for (const [title, language, names] of [
      ['JavaScript in several files', 'javascript', ['main.js', 'stats.js']],
      ['TypeScript in several files', 'typescript', ['main.ts', 'stats.ts']],
      ['HTML and CSS in several files', 'html', ['index.html', 'styles.css']],
    ] as const) {
      await bench(title);
      const skill = await project();
      expect((await level1(skill.id)).capstone.brief!.handIn, title).toMatchObject({ kind: 'code', language, files: names });
      b.close();
    }
    await bench();
  });

  it('is refused, and not published, when it asks for files that cannot be handed in', async () => {
    // A builder that keeps asking for a file outside the project, however often it is told.
    const stubborn: MockFixture = (input) => {
      const out = demoExam({ ...input, skill: { ...input?.skill, title: 'Python in several files' } }) as { capstone: { deliverable: { files?: string[] } } | null };
      if (input?.mode === 'capstone' && out.capstone) out.capstone.deliverable.files = ['main.py', '../../secrets.py'];
      return out;
    };
    b = await makeBench({ fixtures: { 'exam.build': stubborn } });
    b.services.db.update(engineConfig).set({ dailyCallCap: 5000 }).where(eq(engineConfig.id, 'default')).run();
    const skill = await asked();
    const check = await level1(skill.id);
    expect(check.capstone.state).toBe('stopped');
    expect(check.capstone.brief).toBeNull();
    expect(projectExam().currentVersionId).toBeNull();
    // It was told why, in the words of the check, and nothing of it reached a reviewer.
    const repairs = b.mock.requests.filter((r) => r.taskId === 'exam.build' && r.inputJson.includes('"mode":"capstone"'));
    expect(repairs.length).toBeGreaterThan(1);
    expect(b.mock.requests.some((r) => r.taskId === 'exam.build' && `${r.inputJson} ${r.systemPrompt}`.includes('capstone.deliverable.files'))).toBe(true);
    expect(sent('content.verify').some((i) => i.content_kind === 'capstone')).toBe(false);
  });
});

describe('handing in several files', () => {
  it('refuses, in words and before anything is stored or any call is held, files that are too many, too long or badly named', async () => {
    await bench();
    const skill = await project();
    const before = b.mock.requests.length;
    const big = (n: number) => 'x'.repeat(n);
    const refused: [string, unknown, string][] = [
      ['too many files', files({ files: Array.from({ length: PROJECT_FILES_MAX + 1 }, (_, i) => ({ name: `f${i}.py`, content: 'x = 1\n' })), entry: 'f0.py' }), `up to ${PROJECT_FILES_MAX} files`],
      ['no file', files({ files: [] }), 'at least one file'],
      ['a folder in a name', files({ files: [{ name: 'main.py', content: MAIN }, { name: 'lib/stats.py', content: STATS }] }), 'folder'],
      ['".." in a name', files({ files: [{ name: 'main.py', content: MAIN }, { name: '../stats.py', content: STATS }] }), 'folder or ".."'],
      ['a full path', files({ files: [{ name: 'C:\\Users\\x\\main.py', content: MAIN }], entry: 'C:\\Users\\x\\main.py' }), 'folder'],
      ['another language’s ending', files({ files: [{ name: 'main.py', content: MAIN }, { name: 'stats.js', content: STATS }] }), 'ends in .py'],
      ['no ending', files({ files: [{ name: 'main.py', content: MAIN }, { name: 'stats', content: STATS }] }), 'ends in .py'],
      ['a space in a name', files({ files: [{ name: 'main.py', content: MAIN }, { name: 'my stats.py', content: STATS }] }), 'letters, digits and underscores'],
      ['the same name twice', files({ files: [{ name: 'main.py', content: MAIN }, { name: 'Main.py', content: STATS }] }), 'Two files'],
      ['the name of a module of Python’s own', files({ files: [{ name: 'main.py', content: MAIN }, { name: 'random.py', content: STATS }] }), 'Python has a module of its own called "random"'],
      ['an entry that is no file', files({ entry: 'start.py' }), 'which file the run starts in'],
      ['one file too long', files({ files: [{ name: 'main.py', content: big(PROJECT_FILE_MAX + 12) }] }), '12 characters too long'],
      ['all files too long together', files({ files: [{ name: 'main.py', content: big(3000) }, { name: 'stats.py', content: big(3000) }] }), '600 characters too long together'],
      ['an empty file', files({ files: [{ name: 'main.py', content: MAIN }, { name: 'stats.py', content: ' \n' }] }), '“stats.py” is empty'],
      ['a field that is not files', { type: 'capstone_files', language: 'python', files: 'main.py', entry: 'main.py', run: null }, 'Write your project in the editor first'],
      ['a language that cannot be several files', files({ language: 'sql' as never }), 'Write your project in the editor first'],
    ];
    for (const [what, handIn, words] of refused) {
      const res = await submit(skill.id, handIn);
      expect(res.status, what).toBe(400);
      expect((await res.json()).error, what).toContain(words);
    }
    // The right shape in another language, one program in one file, and plain words: this brief takes none of them.
    const js = await submit(skill.id, files({ language: 'javascript', files: [{ name: 'main.js', content: 'console.log(1)' }], entry: 'main.js' }));
    expect([js.status, (await js.json()).error]).toEqual([400, 'This project is written in Python.']);
    const one = await submit(skill.id, { type: 'capstone_code', language: 'python', code: MAIN, run: null });
    expect([one.status, (await one.json()).error]).toEqual([400, 'This project is handed in as a program of several files in Python.']);
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/submit`, { text: FULL })).status).toBe(400);
    // Nothing was stored, no job was made, and no call was made or held.
    await b.services.jobs.idle();
    expect(subs()).toHaveLength(0);
    expect(db().select().from(attempts).all().filter((a) => a.context === 'capstone')).toHaveLength(0);
    expect(gradeJobs()).toHaveLength(0);
    expect(b.mock.requests.length).toBe(before);
    expect((await level1(skill.id)).capstone.state).toBe('ready');
  });

  it('is read by two graders who are each given every file whole, named and apart, out of exactly the two calls the job holds', async () => {
    await bench();
    const skill = await project();
    const others = b.mock.requests.length;
    const res = await submit(skill.id, files({ run: { ...RUN, stdout: `${RUN.stdout}${'y'.repeat(5000)}` } }));
    expect(res.status).toBe(200);
    await b.services.jobs.idle();
    // Two readings, and no other call of any kind.
    expect(b.mock.requests.slice(others).map((r) => r.taskId)).toEqual(['answer.grade', 'answer.grade']);
    expect(gradeJobs().map((j) => [j.status, j.reservedCalls, j.usedCalls])).toEqual([['succeeded', 2, 2]]);
    const items = sent('answer.grade').slice(-2).map((i) => i.items[0]);
    for (const item of items) {
      // Every file, to its last character, under the app's own line that names it; the entry file first.
      expect(item.production).toBe(projectFilesText(files()));
      expect(item.production).toContain(`===== File 1 of 2: main.py (the run starts here) =====\n${MAIN}`);
      expect(item.production).toContain(`===== File 2 of 2: stats.py =====\n${STATS}`);
      expect(item.production_truncated).toBe(false);
      // The app's own list of the files, apart from the learner's text.
      expect(item.project_files).toMatchObject({ language: 'python', count: 2, entry: 'main.py', files: [{ position: 1, name: 'main.py', characters: MAIN.length, entry: true }, { position: 2, name: 'stats.py', characters: STATS.length, entry: false }] });
      // The learner's own run is the learner's word, cut to what is kept, and never the app's execution.
      expect(item.tool_results).toEqual([]);
      expect(item.learner_run).toMatchObject({ ran: true, started_in: 'main.py', outcome: 'finished', output_cut_short: true });
      expect(item.learner_run.printed).toHaveLength(2000);
      expect(item.learner_run.note).toContain('not proof of anything');
      // The question says it is several files; the rubric is the brief's.
      expect(item.item.prompt_md).toContain('made of several files');
      expect(item.item.rubric).toHaveLength(3);
    }
    // The result is in words, with what was handed in shown back, file by file.
    const check = await level1(skill.id);
    expect(check.capstone.state).toBe('passed');
    expect(check.capstone.result).toMatchObject({ passed: true, text: '', notRead: null, given: { type: 'files', language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: MAIN }, { name: 'stats.py', content: STATS }] } });
    expect(check.capstone.result!.given).toMatchObject({ run: { outcome: 'finished', truncated: true } });
    // One stored answer, with its files, and one receipt.
    const stored = db().select().from(attempts).all().filter((a) => a.context === 'capstone');
    expect(stored).toHaveLength(1);
    expect(stored[0]!.response).toMatchObject({ type: 'capstone_files', entry: 'main.py', files: [{ name: 'main.py', content: MAIN }, { name: 'stats.py', content: STATS }] });
    expect(db().select().from(receipts).all().filter((r) => r.attemptId === stored[0]!.id)).toHaveLength(1);
  });

  it('is read whole at the very most that can be handed in, and a character more is refused before any call', async () => {
    await bench();
    const skill = await project();
    const names = ['main.py', 'b.py', 'c.py', 'd.py', 'e.py'];
    const sizes = [PROJECT_FILE_MAX, PROJECT_FILES_TOTAL_MAX - PROJECT_FILE_MAX - 3, 1, 1, 1];
    const most = files({ files: names.map((name, i) => ({ name, content: `${MARK.slice(0, Math.min(MARK.length, sizes[i]!))}${'x'.repeat(Math.max(0, sizes[i]! - MARK.length))}` })) });
    expect(most.files.reduce((sum, f) => sum + f.content.length, 0)).toBe(PROJECT_FILES_TOTAL_MAX);
    const over = files({ files: most.files.map((f, i) => (i === 4 ? { ...f, content: `${f.content}y` } : f)) });
    const before = b.mock.requests.length;
    const refused = await submit(skill.id, over);
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toContain('1 characters too long together');
    await b.services.jobs.idle();
    expect(b.mock.requests.length).toBe(before);
    expect(gradeJobs()).toHaveLength(0);
    expect((await submit(skill.id, most)).status).toBe(200);
    await b.services.jobs.idle();
    for (const item of sent('answer.grade').slice(-2).map((i) => i.items[0])) {
      expect(item.production_truncated).toBe(false);
      expect(item.production.length).toBeLessThanOrEqual(6000);
      for (const f of most.files) expect(item.production).toContain(f.content);
      expect(item.project_files.count).toBe(5);
    }
  });

  it('holds its two calls and waits for the day’s limit with the files saved, and is read with exactly two', async () => {
    await bench();
    const skill = await project();
    const graded = calls('answer.grade');
    b.services.db.update(engineConfig).set({ dailyCallCap: 1 }).where(eq(engineConfig.id, 'default')).run();
    expect((await submit(skill.id, files())).status).toBe(200);
    await b.services.jobs.idle();
    expect(gradeJobs().map((j) => [j.status, j.reservedCalls])).toEqual([['paused', 2]]);
    expect(calls('answer.grade')).toBe(graded);
    expect((await level1(skill.id)).capstone).toMatchObject({ state: 'grading', job: { status: 'paused' } });
    // One call short: it still waits. Exactly two: it is read, and uses those two and no more.
    const used = b.services.budget.usageToday().calls;
    b.services.db.update(engineConfig).set({ dailyCallCap: used + 1 }).where(eq(engineConfig.id, 'default')).run();
    b.services.jobs.resumePaused();
    await b.services.jobs.idle();
    expect(gradeJobs().map((j) => j.status)).toEqual(['paused']);
    expect(calls('answer.grade')).toBe(graded);
    b.services.db.update(engineConfig).set({ dailyCallCap: used + 2 }).where(eq(engineConfig.id, 'default')).run();
    b.services.jobs.resumePaused();
    await b.services.jobs.idle();
    expect(gradeJobs().map((j) => [j.status, j.usedCalls])).toEqual([['succeeded', 2]]);
    expect(calls('answer.grade')).toBe(graded + 2);
    expect(b.services.budget.usageToday().calls).toBe(used + 2);
  });

  it('after a “not yet” is handed in again with other files, and the result shows the new ones', async () => {
    // A grader that finds the main point of a project of several files and nothing else, unless the hand-in holds the
    // marker. Everything that is not such a project (the lessons and the exam on the way here) it grades as usual.
    const strict: MockFixture = (input) => {
      const out = demoGrade(input) as { results: Record<string, any>[]; warnings: string[] };
      return {
        ...out,
        results: out.results.map((r, i) => {
          const full = !input?.items?.[i]?.project_files || String(input?.items?.[i]?.production ?? '').includes(MARK);
          const rubric: { id: string; points: number; core: boolean }[] = input?.items?.[i]?.item?.rubric ?? [];
          return full ? r : { ...r, grade: 'partial', criteria: rubric.map((c) => ({ criterion_id: c.id, status: c.core ? 'met' : 'missed', points_awarded: c.core ? c.points : 0, note: c.core ? 'Present.' : 'Missing.' })) };
        }),
      };
    };
    await bench('Python programming in several files', { 'answer.grade': strict });
    const skill = await project();
    expect((await submit(skill.id, files())).status).toBe(200);
    // Nothing more is taken while it is being read.
    expect((await submit(skill.id, files())).status).toBe(409);
    await b.services.jobs.idle();
    const first = await level1(skill.id);
    expect(first.capstone).toMatchObject({ state: 'not_yet', result: { passed: false, notRead: null, given: { type: 'files' } } });
    // The form starts again from what was handed in: there is no draft, and the files are in the result.
    expect(first.capstone.brief!.handIn.draft).toBeNull();
    // Renamed, one more file, and another entry file.
    const second = files({ files: [{ name: 'app.py', content: `# ${MARK}\n${MAIN}` }, { name: 'stats.py', content: STATS }, { name: 'notes.py', content: '# what happens with an empty list\n' }], entry: 'app.py' });
    expect((await submit(skill.id, second)).status).toBe(200);
    await b.services.jobs.idle();
    const after = await level1(skill.id);
    expect(after.capstone).toMatchObject({ state: 'passed', result: { passed: true, given: { type: 'files', entry: 'app.py' } } });
    expect((after.capstone.result!.given as { files: { name: string }[] }).files.map((f) => f.name)).toEqual(['app.py', 'stats.py', 'notes.py']);
    expect(subs()).toHaveLength(2);
    expect(gradeJobs().map((j) => [j.reservedCalls, j.usedCalls])).toEqual([[2, 2], [2, 2]]);
  });

  it('is kept to the profile it belongs to', async () => {
    await bench();
    const skill = await project();
    const other = await b.newProfile('Grace');
    expect((await submit(skill.id, files(), other)).status).toBe(404);
    expect((await keep(skill.id, { files: [{ name: 'main.py', content: MARK }], entry: 'main.py' }, other)).status).toBe(404);
    expect(subs()).toHaveLength(0);
    expect(projectExam().draft).toBeNull();
    expect((await submit(skill.id, files())).status).toBe(200);
    await b.services.jobs.idle();
    expect((await b.call(`/api/skills/${skill.id}/exams`, { profile: other })).status).toBe(404);
  });
});

describe('the draft of a project of several files', () => {
  const draft = { files: [{ name: 'main.py', content: `print("${MARK}")\n` }, { name: 'stats.py', content: '' }, { name: 'notes.py', content: '  # indented\n' }], entry: 'main.py' };

  it('keeps every file and the entry file as typed, shows them again, and is never graded or sent to a model', async () => {
    await bench();
    const skill = await project();
    const before = { requests: b.mock.requests.length, attempts: db().select().from(attempts).all().length, jobs: db().select().from(generationJobs).all().length };
    const saved = await keep(skill.id, draft);
    expect([saved.status, await saved.json()]).toEqual([200, { kept: true }]);
    expect((await level1(skill.id)).capstone.brief!.handIn.draft).toEqual(draft);
    expect(projectExam().draft).toMatchObject({ ...draft, savedAt: expect.any(Number) });
    // Another entry file, a file renamed, one taken away: the newest save stands, whole.
    const next = { files: [{ name: 'app.py', content: 'import stats\n' }, { name: 'stats.py', content: 'x = 1\n' }], entry: 'stats.py' };
    expect((await keep(skill.id, next)).status).toBe(200);
    expect((await level1(skill.id)).capstone.brief!.handIn.draft).toEqual(next);
    // Longer than can be handed in is still kept, so nothing typed is lost while it is cut down.
    const long = { files: [{ name: 'main.py', content: 'x'.repeat(PROJECT_FILES_TOTAL_MAX + 500) }], entry: 'main.py' };
    expect(await (await keep(skill.id, long)).json()).toEqual({ kept: true });
    // Files with nothing in them are no draft.
    expect(await (await keep(skill.id, { files: [{ name: 'main.py', content: '' }, { name: 'stats.py', content: '\n' }], entry: 'main.py' })).json()).toEqual({ kept: false });
    expect(projectExam().draft).toBeNull();
    await b.services.jobs.idle();
    expect({ requests: b.mock.requests.length, attempts: db().select().from(attempts).all().length, jobs: db().select().from(generationJobs).all().length }).toEqual(before);
  });

  it('refuses files under names a project’s files cannot have, too many of them, and too much to keep', async () => {
    await bench();
    const skill = await project();
    const refused: unknown[] = [
      { files: [{ name: '../main.py', content: 'x' }], entry: '../main.py' },
      { files: [{ name: 'a/main.py', content: 'x' }], entry: 'a/main.py' },
      { files: [{ name: 'main.js', content: 'x' }], entry: 'main.js' },
      { files: [{ name: 'main.py', content: 'x' }], entry: 'gone.py' },
      { files: [{ name: 'main.py', content: 'x' }] },
      { files: Array.from({ length: PROJECT_FILES_MAX + 1 }, (_, i) => ({ name: `f${i}.py`, content: 'x' })), entry: 'f0.py' },
      { files: [{ name: 'main.py', content: 'x'.repeat(PROJECT_DRAFT_FILES_TOTAL_MAX) }, { name: 'b.py', content: 'x' }], entry: 'main.py' },
      { files: [{ name: 'main.py', content: 'x', path: 'C:\\' }], entry: 'main.py' },
    ];
    for (const sent of refused) expect((await keep(skill.id, sent)).status, JSON.stringify(sent).slice(0, 70)).toBe(400);
    expect(projectExam().draft).toBeNull();
    // A draft of one program is not this project's draft: it is not kept.
    expect(await (await keep(skill.id, { code: 'print(1)' })).json()).toEqual({ kept: false });
    expect(projectExam().draft).toBeNull();
  });

  it('is removed by the hand-in, and after a “not yet” a new one comes before the files that were handed in', async () => {
    // A grader that finds nothing in a project of several files, and grades everything else as usual.
    const nothing: MockFixture = (input) => {
      const out = demoGrade(input) as { results: Record<string, any>[]; warnings: string[] };
      return { ...out, results: out.results.map((r, i) => (input?.items?.[i]?.project_files ? { ...r, grade: 'lapsed', criteria: r.criteria.map((c: Record<string, unknown>) => ({ ...c, status: 'missed', points_awarded: 0, note: 'Missing.' })) } : r)) };
    };
    await bench('Python programming in several files', { 'answer.grade': nothing });
    const skill = await project();
    expect((await keep(skill.id, draft)).status).toBe(200);
    expect((await submit(skill.id, files())).status).toBe(200);
    expect(projectExam().draft).toBeNull();
    await b.services.jobs.idle();
    expect((await level1(skill.id)).capstone).toMatchObject({ state: 'not_yet', brief: { handIn: { draft: null } } });
    expect((await keep(skill.id, draft)).status).toBe(200);
    expect((await level1(skill.id)).capstone.brief!.handIn.draft).toEqual(draft);
    // Emptied after a hand-in: kept as emptied, so the form does not fill itself again from that hand-in.
    expect(await (await keep(skill.id, { files: [{ name: 'main.py', content: '' }], entry: 'main.py' })).json()).toEqual({ kept: true });
    expect((await level1(skill.id)).capstone.brief!.handIn.draft).toEqual({});
  });
});

describe('what is stored', () => {
  it('goes into the profile’s export with its files and its draft, comes back with an import, and is graded as it was', async () => {
    await bench();
    const skill = await project();
    expect((await submit(skill.id, files({ files: [{ name: 'main.py', content: `# ${MARK}\n${MAIN}` }, { name: 'stats.py', content: STATS }] }))).status).toBe(200);
    await b.services.jobs.idle();
    expect((await level1(skill.id)).capstone.state).toBe('passed');
    const exported: ProfileExportDto = await (await b.call(`/api/profiles/${b.profileId}/export`)).json();
    const answer = exported.json.tables.attempts!.find((r) => r.context === 'capstone')!;
    expect(JSON.parse(String(answer.response_json))).toMatchObject({ type: 'capstone_files', language: 'python', entry: 'main.py', files: [{ name: 'main.py', content: `# ${MARK}\n${MAIN}` }, { name: 'stats.py', content: STATS }] });
    expect((await b.call(`/api/profiles/${b.profileId}`, { method: 'DELETE' })).status).toBe(200);
    expect(JSON.stringify(db().select().from(attempts).all())).not.toContain(MARK);
    const imported = await b.call('/api/profiles/import', { method: 'POST', body: JSON.stringify(exported.json), profile: null });
    expect(imported.status).toBe(201);
    const back = (await (await b.call(`/api/skills/${skill.id}/exams`, { profile: b.profileId })).json()) as LevelCheckDto[];
    expect(back[0]!.capstone).toMatchObject({ state: 'passed', result: { passed: true, given: { type: 'files', entry: 'main.py' } } });
    expect((back[0]!.capstone.result!.given as { files: { name: string; content: string }[] }).files).toEqual([{ name: 'main.py', content: `# ${MARK}\n${MAIN}` }, { name: 'stats.py', content: STATS }]);
  });

  it('carries a draft of several files through an export and an import', async () => {
    await bench();
    const skill = await project();
    const draft = { files: [{ name: 'main.py', content: `print("${MARK}")\n` }, { name: 'stats.py', content: 'x = 1\n' }], entry: 'stats.py' };
    expect((await keep(skill.id, draft)).status).toBe(200);
    const exported: ProfileExportDto = await (await b.call(`/api/profiles/${b.profileId}/export`)).json();
    expect(JSON.parse(String(exported.json.tables.exams!.find((r) => r.mode === 'capstone')!.draft_json))).toMatchObject(draft);
    expect((await b.call(`/api/profiles/${b.profileId}`, { method: 'DELETE' })).status).toBe(200);
    expect((await b.call('/api/profiles/import', { method: 'POST', body: JSON.stringify(exported.json), profile: null })).status).toBe(201);
    const back = (await (await b.call(`/api/skills/${skill.id}/exams`, { profile: b.profileId })).json()) as LevelCheckDto[];
    expect(back[0]!.capstone.brief!.handIn.draft).toEqual(draft);
  });
});

describe('a project of one file', () => {
  it('is what it was: written as one program, handed in as one, read by two graders, and told nothing of files', async () => {
    await bench('Python programming');
    const skill = await project();
    expect(brief().capstone.deliverable).not.toHaveProperty('files');
    expect(brief().exercises[0]!.prompt_md).toContain('as one program in Python, of up to 6,000 characters');
    expect((await level1(skill.id)).capstone.brief!.handIn).toMatchObject({ kind: 'code', language: 'python', files: null });
    // Several files are not this brief's hand-in.
    const several = await submit(skill.id, files());
    expect([several.status, (await several.json()).error]).toEqual([400, 'This project is handed in as one program in Python, in one file.']);
    // A draft of files is not kept for it, and its own draft is.
    expect(await (await keep(skill.id, { files: [{ name: 'main.py', content: 'x' }], entry: 'main.py' })).json()).toEqual({ kept: false });
    expect(await (await keep(skill.id, { code: 'print(1)\n' })).json()).toEqual({ kept: true });
    const others = b.mock.requests.length;
    expect((await submit(skill.id, { type: 'capstone_code', language: 'python', code: MAIN, run: RUN })).status).toBe(200);
    await b.services.jobs.idle();
    expect(b.mock.requests.slice(others).map((r) => r.taskId)).toEqual(['answer.grade', 'answer.grade']);
    expect(gradeJobs().map((j) => [j.reservedCalls, j.usedCalls])).toEqual([[2, 2]]);
    for (const item of sent('answer.grade').slice(-2).map((i) => i.items[0])) {
      expect(item.production).toBe(MAIN);
      expect(item).not.toHaveProperty('project_files');
      expect(item.learner_run).toMatchObject({ ran: true, printed: RUN.stdout });
      expect(item.learner_run).not.toHaveProperty('started_in');
    }
    expect((await level1(skill.id)).capstone.result).toMatchObject({ passed: true, given: { type: 'code', language: 'python', code: MAIN } });
  });

  it('handed in before this part still reads, shows and grades as it did', async () => {
    await bench('Python programming');
    const skill = await project();
    // A stored hand-in exactly as an earlier version wrote it, waiting to be graded.
    const cap = projectExam();
    const old = { type: 'capstone_code', language: 'python', code: 'print("stored before")\n', run: null };
    const now = b.services.now();
    db().insert(attempts).values({ id: 'OLDATTEMPT0000000000000001', createdAt: now, updatedAt: now, profileId: b.profileId, skillId: skill.id, lessonId: null, contentVersionId: cap.currentVersionId!, itemId: 'capstone', nodeKey: 'capstone:L1', context: 'capstone', response: old, submittedAt: now }).run();
    db().insert(capstoneSubmissions).values({ id: 'OLDSUBMISSION0000000000001', createdAt: now, updatedAt: now, profileId: b.profileId, skillId: skill.id, levelId: cap.levelId, examId: cap.id, briefVersionId: cap.currentVersionId!, submissionRef: 'OLDATTEMPT0000000000000001', status: 'grading', receiptIds: [], score: null, passed: null, error: "Grading didn't finish. Your project is saved; try again." }).run();
    expect((await b.post(`/api/skills/${skill.id}/levels/L1/capstone/regrade`)).status).toBe(200);
    await b.services.jobs.idle();
    const items = sent('answer.grade').slice(-2).map((i) => i.items[0]);
    expect(items.map((i) => i.production)).toEqual(['print("stored before")\n', 'print("stored before")\n']);
    for (const item of items) expect(item).not.toHaveProperty('project_files');
    expect(gradeJobs().map((j) => [j.reservedCalls, j.usedCalls])).toEqual([[2, 2]]);
    expect((await level1(skill.id)).capstone.result).toMatchObject({ given: { type: 'code', code: 'print("stored before")\n', run: null } });
  });
});
