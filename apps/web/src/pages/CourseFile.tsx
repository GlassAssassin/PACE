// A course as a file (Phase 6): saving a course from its page, taking one in on the Skills page, and
// the line a course from a file carries on its page. None of it makes an AI call.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { CourseFileSummary, CourseOriginDto } from '@pace/core';
import { api } from '../api';
import { runCodeChecksNow } from '../code/CodeChecks';
import { Button, ButtonLink, Card, Field, Input, Notice } from '../ui';

const COURSE_FILE_LIMIT = 20 * 1024 * 1024;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What a file holds, as a sentence: only what is there. */
function holds(s: CourseFileSummary): string {
  const parts = [
    `the concepts of ${plural(s.levels, 'level')}`,
    s.lessons > 0 ? plural(s.lessons, 'written lesson') : 'no written lesson',
    ...(s.exams > 0 ? [plural(s.exams, 'level exam')] : []),
    ...(s.projects > 0 ? [plural(s.projects, 'project')] : []),
    ...(s.transfers > 0 ? [plural(s.transfers, 'transfer question')] : []),
  ];
  return `${parts.slice(0, -1).join(', ')}${parts.length > 1 ? ' and ' : ''}${parts.at(-1)}`;
}

/** Where a course came from, for its page. Null for a course written on this copy, and while it is not known yet. */
export function useCourseOrigin(skillId: string): CourseOriginDto | null {
  const query = useQuery({
    queryKey: ['course-origin', skillId],
    queryFn: () => api.courseOrigin(skillId),
    enabled: !!skillId,
    // While a lesson's code is still being run in the sandbox, look again until it is settled.
    refetchInterval: (q) => ((q.state.data?.origin?.lessonsWaitingForCode ?? 0) > 0 ? 3000 : false),
  });
  return query.data?.origin ?? null;
}

/** The line a course from a file carries: its lessons were not checked on this copy. */
export function CourseOriginNote({ origin }: { origin: CourseOriginDto | null }) {
  if (!origin) return null;
  return (
    <div data-testid="course-origin">
      <Notice tone="neutral" title="This course came from a file">
        Its lessons were checked where they were written, not here.
        {origin.brought.exams + origin.brought.projects + origin.brought.transfers > 0 && ' The same goes for the exams, projects and transfer questions the file brought.'} PACE checked the file’s shape and rules before storing
        it, and made no AI call.
        {origin.lessonsWrittenHere > 0 && ` ${plural(origin.lessonsWrittenHere, 'lesson')} written on this computer since then ${origin.lessonsWrittenHere === 1 ? 'was' : 'were'} checked here in the usual way.`}
        {origin.lessonsWaitingForCode > 0 &&
          ` ${plural(origin.lessonsWaitingForCode, 'lesson')} from the file ${origin.lessonsWaitingForCode === 1 ? 'holds' : 'hold'} code. That code is run in the sandbox in this window before the lesson is offered; keep the window open.`}
        {origin.lessonsFromFile === 0 && origin.lessonsWrittenHere === 0 && origin.lessonsWaitingForCode === 0 && ' The file brought the course map; its lessons are written here when you get to them.'}
      </Notice>
    </div>
  );
}

function download(text: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** On a course's page: save the course, and nothing about the person who took it, as one file. */
export function CourseFileCard({ skillId }: { skillId: string }) {
  const save = useMutation({
    mutationFn: () => api.exportCourse(skillId),
    onSuccess: (data) => download(JSON.stringify(data.json), `${data.filename}.pace-course.json`),
  });
  return (
    <Card title="Share this course as a file">
      <div className="min-w-0 space-y-3 break-words" data-testid="course-file">
        <p>
          A second learner on this computer, or you on another one, can take this course from a file without it being written again. The file holds the course: what you asked to learn and your goal, as
          you typed them, the course map, and every lesson, exam, project and transfer question that is written.
        </p>
        <p className="text-muted">
          It holds nothing you did: no answers, results, reviews, notes, reports or conversations, and not your name. The lessons were written for one learner, so their length and examples may show an age range
          or a session length. Read a lesson or two before you pass the file on.
        </p>
        <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="export-course">
          {save.isPending ? 'Checking the file…' : 'Save the course as a file'}
        </Button>
        {save.isSuccess && (
          <div data-testid="export-course-result">
            <Notice tone="ok" title="The course file is in your downloads">
              It holds {holds(save.data.summary)}, and starts at “{save.data.summary.startLevel}”.
              {save.data.lessonsLeftOut > 0 &&
                ` ${plural(save.data.lessonsLeftOut, 'written lesson')} ${save.data.lessonsLeftOut === 1 ? 'is' : 'are'} not in it: a lesson that was reshaped for you (after a concept you skipped, or to go over something again) is written afresh for whoever takes the file.`}
              {save.data.othersLeftOut > 0 && ` ${plural(save.data.othersLeftOut, 'exam, project or transfer question')} did not pass this version’s checks and ${save.data.othersLeftOut === 1 ? 'was' : 'were'} left out.`}
            </Notice>
            {save.data.lessonsFromMaterial > 0 && (
              <div className="mt-3" data-testid="export-course-material">
                <Notice tone="warn" title="Some of it was written from your own material">
                  {plural(save.data.lessonsFromMaterial, 'lesson')} in the file {save.data.lessonsFromMaterial === 1 ? 'was' : 'were'} written from material you added. The material itself is not in the file, and
                  neither is which part of it each explanation came from. A lesson can still repeat short parts of it in its own text, so read {save.data.lessonsFromMaterial === 1 ? 'it' : 'those lessons'} before
                  you pass the file on.
                </Notice>
              </div>
            )}
          </div>
        )}
        {save.isError && <Notice tone="danger">{save.error.message}</Notice>}
      </div>
    </Card>
  );
}

/** On the Skills page: take a course in from a file, as a new skill of the profile in use. */
export function ImportCourseCard() {
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const take = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('Choose a course file first.');
      if (file.size > COURSE_FILE_LIMIT) throw new Error('The course file is too large. The limit is 20 MiB.');
      let document: unknown;
      try {
        document = JSON.parse(await file.text());
      } catch {
        throw new Error('This file could not be read. Choose a PACE course file (its name ends in .pace-course.json).');
      }
      return api.importCourse(document);
    },
    onSuccess: (made) => {
      // Lessons with code are run in this window's sandbox before they are offered. No job announces them, so the window looks now.
      if (made.codeLessons > 0) void runCodeChecksNow().then(() => qc.invalidateQueries());
      return qc.invalidateQueries({ queryKey: ['skills'] });
    },
  });
  return (
    <Card title="Take a course from a file">
      <div className="min-w-0 space-y-3 break-words" data-testid="import-course">
        <p>
          A course file holds a course that was written on another computer, or for another learner here. Taking it in makes a new skill with nothing started, and no AI call. Lessons the file does not hold are written
          here when you get to them.
        </p>
        <p className="text-muted">The file is checked before anything is stored, and refused whole if anything in it is wrong. Its lessons were checked where they were written, not here.</p>
        <Field label="Course file" hint="A file saved from a course’s page, up to 20 MiB.">
          <Input
            type="file"
            accept=".json,application/json"
            disabled={take.isPending}
            className="min-w-0 max-w-full py-2 text-sm"
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              take.reset();
            }}
            data-testid="import-course-file"
          />
        </Field>
        <Button onClick={() => take.mutate()} disabled={!file || take.isPending} data-testid="import-course-go">
          {take.isPending ? 'Checking the file…' : 'Take this course'}
        </Button>
        {take.isSuccess && (
          <div className="space-y-3" data-testid="import-course-result">
            <Notice tone="ok" title={`“${take.data.title}” is now one of your skills`}>
              The file brought {holds(take.data.summary)}. The course starts at “{take.data.summary.startLevel}”. Nothing is started, and nothing is due.
              {take.data.codeLessons > 0 &&
                ` ${plural(take.data.codeLessons, 'lesson')} ${take.data.codeLessons === 1 ? 'holds' : 'hold'} code, which is run in the sandbox in this window before the lesson is offered.`}
            </Notice>
            <ButtonLink to={`/skills/${take.data.skillId}`} variant="primary" data-testid="open-imported-course">
              Open the course
            </ButtonLink>
          </div>
        )}
        {take.isError && (
          <div data-testid="import-course-error">
            <Notice tone="danger">{take.error.message}</Notice>
          </div>
        )}
      </div>
    </Card>
  );
}
