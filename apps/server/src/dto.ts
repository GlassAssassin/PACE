import type { JobDto, JobRow } from '@pace/core';

export const LIMIT_MESSAGE = 'Claude usage limit reached. Background work resumes when the limit resets.';

export const toJob = (j: JobRow): JobDto => ({
  id: j.id,
  kind: j.kind,
  stage: j.stage,
  progress: j.progress,
  status: j.status,
  error: j.error,
  usedCalls: j.usedCalls,
  reservedCalls: j.reservedCalls,
  createdAt: j.createdAt,
  updatedAt: j.updatedAt,
});
