import type { AssetDto, AssetsDto, CodeCheckClaimDto, CodeCheckReport, DesktopSettingsDto, DeviceRecord, MaterialDetailDto, MaterialListDto, MediaUploadDto, ProfileExportDto, ProjectDraft, ProjectHandIn, RemoteAccessDto, RemoteSelfDto, TailscaleLookDto } from '@pace/core';
import type { BackupSettings, BackupStatusDto, CourseExportDto, CourseImportDto, CourseOriginDto } from '@pace/core';
import type { WidgetInput } from '@pace/core/widgets';
import type {
  CallDetailDto,
  CallDto,
  DashboardDto,
  EngineConfigDto,
  ExamSittingDto,
  LevelCheckDto,
  OwnerGrade,
  OwnerMarksDto,
  OwnerMarksStateDto,
  TransferOfferDto,
  TransferPlayDto,
  ActivityDto,
  ActivityMark,
  ActivityPart,
  EngineStatusDto,
  HowYouLearnDto,
  JobDto,
  LessonAction,
  LessonPlayDto,
  ProbePlayDto,
  PlacementDto,
  UnitCheckDto,
  ProfileDto,
  ProfileInput,
  PromptDetailDto,
  PromptSummaryDto,
  ReplanDto,
  ReportDto,
  ReportInput,
  ReviewAction,
  ReviewPlayDto,
  ReviewStartInput,
  SelftestDto,
  SessionDto,
  SkillDetailDto,
  SkillInput,
  SkillSummaryDto,
  TodayDto,
  TutorAskDto,
  TutorButton,
  TutorCardDto,
  TutorEvent,
  TutorThreadDto,
  UsageDayDto,
} from '@pace/core';

let session: SessionDto | null = null;
let activeProfileId: string | null = localStorage.getItem('pace.profile');

/**
 * Counts the times this window has changed profile. Everything asked of the server is asked as the
 * profile that was open at that moment, and an answer that comes back after a change is thrown away:
 * it belongs to pages that are no longer on the screen, and must never reach the ones that are.
 */
let profileEpoch = 0;
const switchListeners = new Set<() => void>();

export const getActiveProfileId = () => activeProfileId;
export function setActiveProfileId(id: string | null): void {
  if (id === activeProfileId) return;
  activeProfileId = id;
  profileEpoch++;
  if (id) localStorage.setItem('pace.profile', id);
  else localStorage.removeItem('pace.profile');
  for (const forget of switchListeners) forget();
}

/** For anything this window keeps outside its pages (a cache in a module): called when the profile changes, to throw it away. */
export function onProfileSwitch(forget: () => void): () => void {
  switchListeners.add(forget);
  return () => switchListeners.delete(forget);
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The answer to a request made for a profile that is no longer the one open in this window. Nobody is left to read it. */
export class ProfileSwitched extends ApiError {
  constructor() {
    super(0, 'The profile was changed while this was on its way.');
  }
}

/** Who a request is made as: fixed at the moment it is made, whatever the window does while it is on its way. */
interface Asker {
  profileId: string | null;
  epoch: number;
}
const asker = (): Asker => ({ profileId: activeProfileId, epoch: profileEpoch });
/** Requests about the installation, not about a profile: their answers are good whoever is open. */
const ANY_PROFILE = /^\/api\/(?:profiles|profiles\/import|ping|session)$/;
/** Throws when the window has changed profile since this request was made. */
function stillOpen(as: Asker, path = ''): void {
  if (as.epoch !== profileEpoch && !ANY_PROFILE.test(path)) throw new ProfileSwitched();
}

/** The session, if this window already has it. For what must be decided while drawing, without waiting. */
export const sessionIfKnown = (): SessionDto | null => session;

const LAUNCH_PROOF = 'pace.launch';

/**
 * Takes the proof `/launch` put in the address's fragment, keeps it in this origin's own storage, and wipes
 * it from the address bar and history. Called once, before the app draws (`main.tsx`).
 */
export function takeLaunchProof(): void {
  const found = /^#pace-launch=([a-f0-9]{64})$/.exec(window.location.hash);
  if (!found) return;
  try {
    localStorage.setItem(LAUNCH_PROOF, found[1]!);
  } catch {
    /* storage refused: the session check below will say so */
  }
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
}

async function ensureSession(): Promise<SessionDto> {
  if (session) return session;
  let proof = '';
  try {
    proof = localStorage.getItem(LAUNCH_PROOF) ?? '';
  } catch {
    /* no storage: the server answers "not launched" */
  }
  const res = await fetch('/api/session', { cache: 'no-store', headers: proof ? { 'x-pace-launch-proof': proof } : {} });
  if (res.status === 401) {
    // Only a device at the owner's remote address is ever answered this way: it is no longer paired
    // (the owner removed it). Loading the page again brings the pairing screen, which is all it may have.
    const why = (await res.json().catch(() => null)) as { code?: string; error?: string } | null;
    if (why?.code === 'unpaired') window.location.replace('/');
    // At the computer: this window was not opened by PACE itself (or PACE has restarted since), so it holds no proof.
    if (why?.code === 'not_launched') throw new ApiError(401, why.error ?? 'This window was not opened by PACE. Close it and open PACE from its shortcut.');
  }
  if (!res.ok) throw new ApiError(res.status, 'Could not start a session with the app server.');
  session = (await res.json()) as SessionDto;
  return session;
}

function headers(token: string, json: boolean, as: Asker): HeadersInit {
  const h: Record<string, string> = { 'x-pace-token': token };
  if (as.profileId) h['x-pace-profile'] = as.profileId;
  if (json) h['content-type'] = 'application/json';
  return h;
}

/** `keepalive`: the request is finished even if the page is closed while it is on its way (a draft's last save). */
function request<T>(method: string, path: string, body?: unknown, retried = false, keepalive = false): Promise<T> {
  // Read here, before anything is awaited: a page that saves as it closes is still saving as its own profile.
  return requestAs<T>(asker(), method, path, body, retried, keepalive);
}

async function requestAs<T>(as: Asker, method: string, path: string, body: unknown, retried: boolean, keepalive: boolean): Promise<T> {
  const s = await ensureSession();
  const text = body === undefined ? undefined : JSON.stringify(body);
  const res = await fetch(path, {
    method,
    headers: headers(s.token, body !== undefined, as),
    body: text,
    // A browser refuses a keepalive request of more than 64 KiB outright. A larger one is sent the ordinary way, and the server answers it.
    ...(keepalive && text !== undefined && new Blob([text]).size < 60_000 ? { keepalive: true } : {}),
  });
  if (res.status === 401) {
    // The server restarted and issued a new token. Fetch it and try once more.
    session = null;
    if (!retried) return requestAs<T>(as, method, path, body, true, keepalive);
  }
  stillOpen(as, path);
  if (!res.ok) {
    const detail = (await res.json().catch(() => null)) as { error?: string; issues?: string[] } | null;
    throw new ApiError(res.status, [detail?.error, ...(detail?.issues ?? [])].filter(Boolean).join(' ') || `Request failed (${res.status}).`);
  }
  const answer = (await res.json()) as T;
  stillOpen(as, path);
  return answer;
}

export type UploadResult = { ok: true; picture: MediaUploadDto } | { ok: false; error: string; fix: string | null };

/** Sends one picture for an upload question. A refusal comes back as what was wrong and what to do about it. */
function sendPicture(address: string, file: Blob): Promise<UploadResult> {
  return sendPictureAs(asker(), address, file, false);
}

async function sendPictureAs(as: Asker, address: string, file: Blob, retried: boolean): Promise<UploadResult> {
  const s = await ensureSession();
  let res: Response;
  try {
    res = await fetch(address, {
      method: 'POST',
      headers: { ...headers(s.token, false, as), 'content-type': 'application/octet-stream' },
      body: file,
    });
  } catch {
    return { ok: false, error: 'The picture could not be sent to the app.', fix: 'Check that the app is still running, then try again.' };
  }
  if (res.status === 401 && !retried) {
    session = null;
    return sendPictureAs(as, address, file, true);
  }
  const body = (await res.json().catch(() => null)) as (Partial<MediaUploadDto> & { error?: string; fix?: string }) | null;
  stillOpen(as);
  if (!res.ok || !body?.id) return { ok: false, error: body?.error ?? `The picture could not be uploaded (${res.status}).`, fix: body?.fix ?? null };
  return { ok: true, picture: body as MediaUploadDto };
}

/** A picture for an upload question in a lesson. */
const uploadPicture = (lessonId: string, itemId: string, file: Blob): Promise<UploadResult> => sendPicture(`/api/media/uploads?lesson=${encodeURIComponent(lessonId)}&item=${encodeURIComponent(itemId)}`, file);
/** A picture for a review card that asks an upload question again. */
const uploadReviewPicture = (sessionId: string, itemId: string, file: Blob): Promise<UploadResult> => sendPicture(`/api/reviews/${encodeURIComponent(sessionId)}/uploads?item=${encodeURIComponent(itemId)}`, file);
/** A picture for the upload question on screen in an exam sitting. */
const uploadExamPicture = (attemptId: string, itemId: string, file: Blob): Promise<UploadResult> => sendPicture(`/api/exams/${encodeURIComponent(attemptId)}/uploads?item=${encodeURIComponent(itemId)}`, file);
/** A picture for a transfer question that asks for one. */
const uploadTransferPicture = (skillId: string, nodeKey: string, itemId: string, file: Blob): Promise<UploadResult> =>
  sendPicture(`/api/transfer/${encodeURIComponent(skillId)}/${encodeURIComponent(nodeKey)}/uploads?item=${encodeURIComponent(itemId)}`, file);

/** One more picture for a level's project that is handed in as pictures. */
const uploadProjectPicture = (skillId: string, levelKey: string, file: Blob): Promise<UploadResult> =>
  sendPicture(`/api/skills/${encodeURIComponent(skillId)}/levels/${encodeURIComponent(levelKey)}/capstone/uploads`, file);

/** Adding material to a skill: the skill's material as it now stands, or why what was given could not be taken. */
export type MaterialResult = { ok: true; list: MaterialListDto } | { ok: false; error: string; fix: string | null };

/** Sends pasted text (as JSON) or a file (as its own bytes, its name in a header) to a skill's material. */
function sendMaterial(skillId: string, given: { title: string; text: string } | { title: string; file: File }): Promise<MaterialResult> {
  return sendMaterialAs(asker(), skillId, given, false);
}

async function sendMaterialAs(as: Asker, skillId: string, given: { title: string; text: string } | { title: string; file: File }, retried: boolean): Promise<MaterialResult> {
  const s = await ensureSession();
  const base = `/api/skills/${encodeURIComponent(skillId)}/materials`;
  let res: Response;
  try {
    res =
      'file' in given
        ? await fetch(`${base}/uploads`, {
            method: 'POST',
            headers: { ...headers(s.token, false, as), 'content-type': 'application/octet-stream', 'x-pace-file-name': encodeURIComponent(given.file.name), 'x-pace-material-title': encodeURIComponent(given.title) },
            body: given.file,
          })
        : await fetch(base, { method: 'POST', headers: headers(s.token, true, as), body: JSON.stringify(given) });
  } catch {
    return { ok: false, error: 'That could not be sent to the app.', fix: 'Check that the app is still running, then try again.' };
  }
  if (res.status === 401 && !retried) {
    session = null;
    return sendMaterialAs(as, skillId, given, true);
  }
  const body = (await res.json().catch(() => null)) as (Partial<MaterialListDto> & { error?: string; fix?: string }) | null;
  stillOpen(as);
  if (!res.ok || !body?.materials) return { ok: false, error: body?.error ?? `That could not be added (${res.status}).`, fix: body?.fix ?? null };
  return { ok: true, list: body as MaterialListDto };
}

/** A stored picture's bytes. Fetched with the session's headers, because an <img> address cannot carry them. */
function pictureBlob(id: string): Promise<Blob> {
  return pictureBlobAs(asker(), id, false);
}

async function pictureBlobAs(as: Asker, id: string, retried: boolean): Promise<Blob> {
  const s = await ensureSession();
  const res = await fetch(`/api/media/${id}`, { headers: headers(s.token, false, as), cache: 'no-store' });
  if (res.status === 401 && !retried) {
    session = null;
    return pictureBlobAs(as, id, true);
  }
  stillOpen(as);
  if (!res.ok) throw new ApiError(res.status, 'That picture is not here.');
  const blob = await res.blob();
  stillOpen(as);
  return blob;
}

export const api = {
  session: ensureSession,
  ping: () => request<{ ok: boolean }>('GET', '/api/ping'),
  // The installed app's daily reminder (Settings → Reminders).
  desktopSettings: () => request<DesktopSettingsDto>('GET', '/api/desktop/settings'),
  /**
   * A way to save the setting that belongs to the profile open now, for as long as it is used: a change
   * that waits its turn behind another save is still sent as that profile, even if the window has moved on,
   * and is finished even if the page is closed meanwhile.
   */
  desktopSettingsSaver: () => {
    const as = asker();
    return (settings: Pick<DesktopSettingsDto, 'reminder' | 'keepRunning'>) => requestAs<DesktopSettingsDto>(as, 'PUT', '/api/desktop/settings', settings, false, true);
  },
  sampleReminder: () => request<{ ok: boolean }>('POST', '/api/desktop/reminder/sample'),
  profiles: () => request<ProfileDto[]>('GET', '/api/profiles'),
  createProfile: (input: ProfileInput) => request<ProfileDto>('POST', '/api/profiles', input),
  exportProfile: (id: string) => request<ProfileExportDto>('GET', `/api/profiles/${id}/export`),
  importProfile: (document: unknown) => request<ProfileDto>('POST', '/api/profiles/import', document),
  deleteProfile: (id: string) => request<{ ok: boolean }>('DELETE', `/api/profiles/${id}`),
  // A course as a file, and automatic backups (Phase 6).
  exportCourse: (id: string) => request<CourseExportDto>('GET', `/api/skills/${id}/course-file`),
  importCourse: (document: unknown) => request<CourseImportDto>('POST', '/api/skills/import', document),
  courseOrigin: (id: string) => request<{ origin: CourseOriginDto | null }>('GET', `/api/skills/${id}/origin`),
  backups: () => request<BackupStatusDto>('GET', '/api/backups'),
  saveBackups: (settings: BackupSettings) => request<BackupStatusDto>('PUT', '/api/backups', settings),
  runBackup: () => request<BackupStatusDto>('POST', '/api/backups/run', {}),
  engine: (refresh = false) => request<EngineStatusDto>('GET', `/api/engine${refresh ? '?refresh=1' : ''}`),
  saveEngineConfig: (config: EngineConfigDto) => request<EngineStatusDto>('PUT', '/api/engine/config', config),
  /** `address`: for an OpenAI-compatible key, the service it is for; the server sends the key nowhere else. */
  setEngineKey: (engine: 'anthropic_api' | 'openai_compatible', key: string | null, address?: string | null) => request<EngineStatusDto>('PUT', '/api/engine/key', { engine, key, address: address ?? null }),
  selftest: () => request<SelftestDto>('POST', '/api/engine/selftest'),
  calls: () => request<CallDto[]>('GET', '/api/calls?limit=100'),
  call: (id: string) => request<CallDetailDto>('GET', `/api/calls/${id}`),
  usage: () => request<UsageDayDto[]>('GET', '/api/usage?days=14'),
  jobs: () => request<JobDto[]>('GET', '/api/jobs'),
  startEngineCheck: (rounds: number) => request<JobDto>('POST', '/api/jobs/engine-check', { rounds }),
  cancelJob: (id: string) => request<{ ok: boolean }>('POST', `/api/jobs/${id}/cancel`),
  skills: () => request<SkillSummaryDto[]>('GET', '/api/skills'),
  skill: (id: string) => request<SkillDetailDto>('GET', `/api/skills/${id}`),
  createSkill: (input: SkillInput) => request<SkillDetailDto>('POST', '/api/skills', input),
  updateSkillSchedule: (id: string, schedule: Partial<Pick<SkillInput, 'dailyMinutes' | 'daysPerWeek' | 'deadline'>>) =>
    request<SkillDetailDto>('PATCH', `/api/skills/${id}`, schedule),
  deleteSkill: (id: string) => request<{ ok: boolean }>('DELETE', `/api/skills/${id}`),
  // A skill's own material: what the learner gave the course to be taught from.
  materials: (skillId: string) => request<MaterialListDto>('GET', `/api/skills/${skillId}/materials`),
  material: (skillId: string, id: string) => request<MaterialDetailDto>('GET', `/api/skills/${skillId}/materials/${id}`),
  addMaterialText: (skillId: string, given: { title: string; text: string }) => sendMaterial(skillId, given),
  addMaterialFile: (skillId: string, file: File, title: string) => sendMaterial(skillId, { title, file }),
  removeMaterial: (skillId: string, id: string) => request<MaterialListDto>('DELETE', `/api/skills/${skillId}/materials/${id}`),
  setEquipment: (id: string, itemId: string, userHas: boolean | null) =>
    request<SkillDetailDto>('PUT', `/api/skills/${id}/equipment/${itemId}`, { userHas }),
  confirmScope: (id: string) => request<SkillDetailDto>('POST', `/api/skills/${id}/confirm`, {}),
  approveOutline: (id: string, placement = false) => request<SkillDetailDto>('POST', `/api/skills/${id}/outline/approve`, { placement }),
  placement: (id: string) => request<PlacementDto>('GET', `/api/skills/${id}/placement`),
  // The device is named so that a question is asked by sound only where this device can take one now.
  placementRatings: (id: string, ratings: PlacementDto['ratings'], deviceKey: string) => request<PlacementDto>('POST', `/api/skills/${id}/placement/ratings`, { ratings, deviceKey }),
  placementAnswer: (id: string, body: { itemId: string; response?: unknown; idk?: boolean }) => request<PlacementDto>('POST', `/api/skills/${id}/placement/answer`, body),
  placementRegrade: (id: string) => request<PlacementDto>('POST', `/api/skills/${id}/placement/regrade`, {}),
  placementStop: (id: string) => request<PlacementDto>('POST', `/api/skills/${id}/placement/stop`, {}),
  placementRetry: (id: string, deviceKey: string) => request<PlacementDto>('POST', `/api/skills/${id}/placement/retry`, { deviceKey }),
  placementSkip: (id: string) => request<SkillDetailDto>('POST', `/api/skills/${id}/placement/skip`, {}),
  placementStart: (id: string, choice: 'placed' | 'lower' | 'zero') => request<SkillDetailDto>('POST', `/api/skills/${id}/placement/start`, { choice }),
  // The quick check at the start of a unit.
  unitCheck: (id: string) => request<UnitCheckDto>('GET', `/api/unit-checks/${id}`),
  unitCheckAnswer: (id: string, body: { itemId: string; response?: unknown; idk?: boolean }) => request<UnitCheckDto>('POST', `/api/unit-checks/${id}/answer`, body),
  unitCheckRegrade: (id: string) => request<UnitCheckDto>('POST', `/api/unit-checks/${id}/regrade`, {}),
  unitCheckLeave: (id: string) => request<UnitCheckDto>('POST', `/api/unit-checks/${id}/leave`, {}),
  unitCheckSkipGap: (id: string, gapId: string) => request<UnitCheckDto>('POST', `/api/unit-checks/${id}/gaps/${gapId}/skip`, {}),
  changeOutline: (id: string, feedback: string) => request<SkillDetailDto>('POST', `/api/skills/${id}/outline/change`, { feedback }),
  retrySkill: (id: string) => request<SkillDetailDto>('POST', `/api/skills/${id}/retry`, {}),
  keepOutline: (id: string) => request<SkillDetailDto>('POST', `/api/skills/${id}/outline/keep`, {}),
  generateLesson: (id: string, lessonId: string) => request<SkillDetailDto>('POST', `/api/skills/${id}/lessons/${lessonId}/generate`, {}),
  lesson: (lessonId: string) => request<LessonPlayDto>('GET', `/api/lessons/${lessonId}`),
  startLesson: (lessonId: string) => request<LessonPlayDto>('POST', `/api/lessons/${lessonId}/start`, {}),
  actLesson: (lessonId: string, action: LessonAction) => request<LessonPlayDto>('POST', `/api/lessons/${lessonId}/act`, { action }),
  prompts: () => request<PromptSummaryDto[]>('GET', '/api/prompts'),
  prompt: (file: string) => request<PromptDetailDto>('GET', `/api/prompts/${file}`),
  savePrompt: (file: string, text: string) => request<PromptDetailDto>('PUT', `/api/prompts/${file}`, { text }),
  resetPrompt: (file: string) => request<PromptDetailDto>('DELETE', `/api/prompts/${file}`),
  tutorThread: (lessonId: string) => request<TutorThreadDto>('GET', `/api/lessons/${lessonId}/tutor`),
  clearTutor: (lessonId: string) => request<TutorThreadDto>('DELETE', `/api/lessons/${lessonId}/tutor`),
  /** The tutor beside a lesson (`/api/lessons/<id>`) or beside a review sitting (`/api/reviews/<id>`). */
  tutorAt: (base: string) => request<TutorThreadDto>('GET', `${base}/tutor`),
  clearTutorAt: (base: string) => request<TutorThreadDto>('DELETE', `${base}/tutor`),
  removeTutorNote: (id: string) => request<{ ok: boolean }>('DELETE', `/api/tutor/notes/${id}`),
  removeTutorReviewItem: (id: string) => request<{ ok: boolean }>('DELETE', `/api/tutor/review-items/${id}`),
  tutorWidget: (id: string, body: { prediction: string } | { input: WidgetInput }) => request<TutorCardDto>('POST', `/api/tutor/widgets/${id}`, body),
  today: (mode: TodayDto['mode'], minutes: number) => request<TodayDto>('GET', `/api/today?mode=${mode}&minutes=${minutes}`),
  startReview: (input: ReviewStartInput) => request<ReviewPlayDto>('POST', '/api/reviews/start', input),
  startCheck: (mode: TodayDto['mode']) => request<ReviewPlayDto>('POST', '/api/checks/start', { mode }),
  skipCheck: (mode: TodayDto['mode']) => request<{ ok: boolean }>('POST', '/api/checks/skip', { mode }),
  // "Need more information", the written kind: two short practice problems, played like a short lesson.
  probe: (probeId: string) => request<ProbePlayDto>('GET', `/api/probes/${probeId}`),
  startProbe: (probeId: string, mode: TodayDto['mode']) => request<ProbePlayDto>('POST', `/api/probes/${probeId}/start`, { mode }),
  skipProbe: (probeId: string, mode: TodayDto['mode']) => request<{ ok: boolean }>('POST', `/api/probes/${probeId}/skip`, { mode }),
  actProbe: (probeId: string, action: LessonAction) => request<ProbePlayDto>('POST', `/api/probes/${probeId}/act`, { action }),
  review: (id: string) => request<ReviewPlayDto>('GET', `/api/reviews/${id}`),
  actReview: (id: string, action: ReviewAction, timeMs?: number) => request<ReviewPlayDto>('POST', `/api/reviews/${id}/act`, { action, timeMs }),
  endReview: (id: string) => request<ReviewPlayDto>('POST', `/api/reviews/${id}/end`, {}),
  reportLesson: (lessonId: string, input: ReportInput) => request<ReportDto>('POST', `/api/lessons/${lessonId}/report`, input),
  reportReview: (id: string, input: ReportInput) => request<ReviewPlayDto>('POST', `/api/reviews/${id}/report`, input),
  reports: () => request<ReportDto[]>('GET', '/api/reports'),
  // "Check the grader by hand": the owner's own marks on a sample of the grader's test answers. About the installation, not a profile.
  ownerMarks: () => request<OwnerMarksDto>('GET', '/api/owner-marks'),
  newOwnerSample: () => request<OwnerMarksStateDto>('POST', '/api/owner-marks/sample', {}),
  ownerMark: (sid: string, grade: OwnerGrade, note: string) => request<OwnerMarksStateDto>('POST', '/api/owner-marks/mark', { sid, grade, note }),
  ownerFlag: (sid: string, flagged: boolean, note: string) => request<OwnerMarksStateDto>('POST', '/api/owner-marks/flag', { sid, flagged, note }),
  learningProfile: () => request<HowYouLearnDto>('GET', '/api/learning-profile'),
  saveIntake: (intake: NonNullable<HowYouLearnDto['intake']>) => request<HowYouLearnDto>('POST', '/api/learning-profile/intake', { intake }),
  retryProfileSummary: () => request<HowYouLearnDto>('POST', '/api/learning-profile/summary', {}),
  traitNote: (traitId: string, note: string) => request<HowYouLearnDto>('POST', `/api/learning-profile/traits/${traitId}/note`, { note }),
  removeTraitNote: (traitId: string) => request<HowYouLearnDto>('DELETE', `/api/learning-profile/traits/${traitId}/note`),
  decideAdaptation: (id: string, decision: 'apply' | 'decline' | 'undo') => request<HowYouLearnDto>('POST', `/api/learning-profile/adaptations/${id}`, { decision }),
  /** "Not now" on Today's line for the later look-back. */
  putAwayLookBack: () => request<{ ok: boolean }>('POST', '/api/learning-profile/look-back/later', {}),
  startActivity: (part: ActivityPart | 'delayed') => request<ActivityDto>('POST', `/api/learning-profile/activities/${part}/start`, {}),
  markActivity: (id: string, mark: ActivityMark) => request<{ ok: boolean }>('POST', `/api/learning-profile/activities/${id}/marks/${mark}`, {}),
  finishActivity: (id: string, responses: unknown) => request<HowYouLearnDto>('POST', `/api/learning-profile/activities/${id}/finish`, { responses }),
  replan: (skillId: string) => request<ReplanDto | null>('GET', `/api/skills/${skillId}/replan`),
  startReplan: (skillId: string, text: string) => request<ReplanDto>('POST', `/api/skills/${skillId}/replan`, text ? { request: text } : {}),
  decideReplan: (skillId: string, rid: string, index: number, decision: 'accept' | 'decline') => request<ReplanDto>('POST', `/api/skills/${skillId}/replan/${rid}/actions/${index}`, { decision }),
  answerProof: (skillId: string, rid: string, index: number, body: unknown) => request<ReplanDto>('POST', `/api/skills/${skillId}/replan/${rid}/actions/${index}/answer`, body),
  regradeProof: (skillId: string, rid: string, index: number) => request<ReplanDto>('POST', `/api/skills/${skillId}/replan/${rid}/actions/${index}/regrade`, {}),
  rewriteReport: (id: string) => request<ReportDto>('POST', `/api/reports/${id}/rewrite`, {}),
  deleteReport: (id: string) => request<{ ok: true }>('DELETE', `/api/reports/${id}`),
  // Level exams and capstones, transfer questions and the dashboard (Phase 3).
  levelChecks: (skillId: string) => request<LevelCheckDto[]>('GET', `/api/skills/${skillId}/exams`),
  prepareExam: (skillId: string, levelKey: string) => request<LevelCheckDto[]>('POST', `/api/skills/${skillId}/levels/${levelKey}/exam/prepare`, {}),
  startExam: (skillId: string, levelKey: string) => request<ExamSittingDto>('POST', `/api/skills/${skillId}/levels/${levelKey}/exam/start`, {}),
  examSitting: (attemptId: string) => request<ExamSittingDto>('GET', `/api/exams/${attemptId}`),
  // `saved`: hand in what the sitting already holds for this question (a take or a picture kept from before, or one being left unmeasured).
  answerExam: (attemptId: string, body: { itemId: string; response?: unknown; idk?: boolean; saved?: boolean }) => request<ExamSittingDto>('POST', `/api/exams/${attemptId}/answer`, body),
  /** "Do the other question instead": the written stand-in of the sound question on screen. */
  examStandIn: (attemptId: string, itemId: string) => request<ExamSittingDto>('POST', `/api/exams/${attemptId}/stand-in`, { itemId }),
  submitExam: (attemptId: string) => request<ExamSittingDto>('POST', `/api/exams/${attemptId}/submit`, {}),
  regradeExam: (attemptId: string) => request<ExamSittingDto>('POST', `/api/exams/${attemptId}/regrade`, {}),
  abandonExam: (attemptId: string) => request<ExamSittingDto>('POST', `/api/exams/${attemptId}/abandon`, {}),
  // A timed sitting: what is typed so far is saved as the learner goes, and the server is told when the countdown ends.
  examDraft: (attemptId: string, body: { itemId: string; response: unknown; pauses?: number }) => request<{ saved: boolean; remainingMs: number | null }>('POST', `/api/exams/${attemptId}/draft`, body),
  examTimeUp: (attemptId: string, typed?: { itemId: string; response: unknown }) => request<ExamSittingDto>('POST', `/api/exams/${attemptId}/timeup`, typed ?? {}),
  // A pause carries what is typed at that instant, so it is saved before the question is hidden.
  pauseExam: (attemptId: string, typed?: { itemId: string; response: unknown }) => request<ExamSittingDto>('POST', `/api/exams/${attemptId}/pause`, typed ?? {}),
  resumeExam: (attemptId: string) => request<ExamSittingDto>('POST', `/api/exams/${attemptId}/resume`, {}),
  retakeLater: (attemptId: string) => request<{ ok: boolean }>('POST', `/api/exams/${attemptId}/retake/later`, {}),
  prepareCapstone: (skillId: string, levelKey: string) => request<LevelCheckDto[]>('POST', `/api/skills/${skillId}/levels/${levelKey}/capstone/prepare`, {}),
  submitCapstone: (skillId: string, levelKey: string, text: string) => request<LevelCheckDto[]>('POST', `/api/skills/${skillId}/levels/${levelKey}/capstone/submit`, { text }),
  /** A project handed in as pictures, as a description in their place, or as a program. */
  submitProject: (skillId: string, levelKey: string, handIn: ProjectHandIn) => request<LevelCheckDto[]>('POST', `/api/skills/${skillId}/levels/${levelKey}/capstone/submit`, { handIn }),
  uploadProjectPicture,
  /** What is written for a project so far, kept on this computer until it is handed in. `kept` is false when the draft was empty. */
  saveProjectDraft: (skillId: string, levelKey: string, draft: ProjectDraft) => request<{ kept: boolean }>('POST', `/api/skills/${skillId}/levels/${levelKey}/capstone/draft`, draft, false, true),
  regradeCapstone: (skillId: string, levelKey: string) => request<LevelCheckDto[]>('POST', `/api/skills/${skillId}/levels/${levelKey}/capstone/regrade`, {}),
  dashboard: () => request<DashboardDto>('GET', '/api/dashboard'),
  transferOffer: () => request<TransferOfferDto>('GET', '/api/transfer/offer'),
  transfer: (skillId: string, nodeKey: string) => request<TransferPlayDto>('GET', `/api/transfer/${skillId}/${nodeKey}`),
  transferAnswer: (skillId: string, nodeKey: string, text: string) => request<TransferPlayDto>('POST', `/api/transfer/${skillId}/${nodeKey}/answer`, { text }),
  /** An answer in the shape of the question it names: the sound or picture form, or the written question chosen instead. */
  transferRespond: (skillId: string, nodeKey: string, itemId: string, response: unknown) => request<TransferPlayDto>('POST', `/api/transfer/${skillId}/${nodeKey}/answer`, { itemId, response }),
  transferConfidence: (skillId: string, nodeKey: string, value: number | null) => request<TransferPlayDto>('POST', `/api/transfer/${skillId}/${nodeKey}/confidence`, { value }),
  transferRegrade: (skillId: string, nodeKey: string) => request<TransferPlayDto>('POST', `/api/transfer/${skillId}/${nodeKey}/regrade`, {}),
  transferSkip: (skillId: string, nodeKey: string) => request<{ ok: boolean }>('POST', `/api/transfer/${skillId}/${nodeKey}/skip`, {}),
  // The verification queue for generated code (Phase 4): this window runs a lesson's code in its sandbox and reports back.
  claimCodeCheck: (windowId: string) => request<CodeCheckClaimDto>('POST', '/api/code-checks/claim', { windowId }),
  renewCodeCheck: (id: string, windowId: string) => request<{ ok: boolean }>('POST', `/api/code-checks/${id}/renew`, { windowId }),
  releaseCodeCheck: (id: string, windowId: string) => request<{ ok: boolean }>('POST', `/api/code-checks/${id}/release`, { windowId }),
  reportCodeCheck: (id: string, windowId: string, report: CodeCheckReport) => request<{ outcome: string }>('POST', `/api/code-checks/${id}/report`, { windowId, report }),
  // Phase 5: the model and asset manager, and what this device can do.
  assets: () => request<AssetsDto>('GET', '/api/assets'),
  /** Starts one download. `confirm: true` says the learner agreed to this item; the server refuses without it. */
  downloadAsset: (id: string) => request<AssetDto>('POST', `/api/assets/${id}/download`, { confirm: true }),
  cancelAsset: (id: string) => request<{ ok: boolean }>('POST', `/api/assets/${id}/cancel`),
  deleteAsset: (id: string) => request<AssetDto>('DELETE', `/api/assets/${id}`),
  device: (key: string) => request<{ record: DeviceRecord | null }>('GET', `/api/devices/${key}`),
  saveDevice: (key: string, record: DeviceRecord) => request<{ record: DeviceRecord }>('PUT', `/api/devices/${key}`, record),
  // Pictures (Phase 5). The file itself is the body; the server decides what it is from its bytes and keeps only a re-encoded copy.
  uploadPicture,
  uploadReviewPicture,
  uploadExamPicture,
  uploadTransferPicture,
  picture: (id: string) => pictureBlob(id),
  removePicture: (id: string) => request<{ ok: boolean }>('DELETE', `/api/media/${id}`),
  // Phase 6, Part 6b: PACE on the owner's other devices. All but the last two are answered at the computer only.
  remoteAccess: () => request<RemoteAccessDto>('GET', '/api/remote'),
  setRemoteAccess: (change: { enabled?: boolean; address?: string | null }) => request<RemoteAccessDto>('PUT', '/api/remote', change),
  /** Reads what Tailscale Serve publishes on this computer. It changes nothing there. */
  lookAtTailscale: () => request<TailscaleLookDto>('GET', '/api/remote/tailscale'),
  newPairingCode: (name: string) => request<RemoteAccessDto>('POST', '/api/remote/code', { name }),
  cancelPairingCode: () => request<RemoteAccessDto>('DELETE', '/api/remote/code'),
  renamePairedDevice: (id: string, name: string) => request<RemoteAccessDto>('PATCH', `/api/remote/devices/${id}`, { name }),
  removePairedDevice: (id: string) => request<RemoteAccessDto>('DELETE', `/api/remote/devices/${id}`),
  /** On a paired device: its own name, and leaving. */
  remoteSelf: () => request<RemoteSelfDto>('GET', '/api/remote/self'),
  forgetThisDevice: () => request<{ ok: boolean }>('POST', '/api/remote/forget', {}),
};

/**
 * Sends one message to the tutor and reads its reply as it is written: one event per line.
 * Uses fetch rather than EventSource so the session token can travel in a header.
 */
export function streamTutor(lessonId: string, body: { text?: string; button?: TutorButton }, signal: AbortSignal, onEvent: (event: TutorEvent) => void): Promise<void> {
  return streamTutorAt(`/api/lessons/${lessonId}`, body, signal, onEvent);
}

/** What a window can send the tutor: a message, a button, or the answer to the question its last turn ended on. */
export type TutorSend = { text: string } | { button: TutorButton } | { answer: { id: string; confidence: number | null } | { id: string; run: { status: string; stdout: string; stderr: string } } };
export type { TutorAskDto };

/** The same, beside a lesson (`/api/lessons/<id>`) or a review sitting (`/api/reviews/<id>`). */
export async function streamTutorAt(base: string, body: TutorSend | { text?: string; button?: TutorButton }, signal: AbortSignal, onEvent: (event: TutorEvent) => void): Promise<void> {
  const as = asker();
  const s = await ensureSession();
  const res = await fetch(`${base}/tutor`, { method: 'POST', headers: headers(s.token, true, as), body: JSON.stringify(body), signal });
  stillOpen(as);
  if (!res.ok || !res.body) {
    const detail = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(res.status, detail?.error ?? `Request failed (${res.status}).`);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    // The window changed profile while the tutor was writing: the rest is nobody's to read.
    if (as.epoch !== profileEpoch) {
      void reader.cancel().catch(() => undefined);
      throw new ProfileSwitched();
    }
    if (done) break;
    buffer += value;
    let split: number;
    while ((split = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, split).trim();
      buffer = buffer.slice(split + 1);
      if (line) onEvent(JSON.parse(line) as TutorEvent);
    }
  }
}

/**
 * Follows background-job progress. Uses fetch rather than EventSource so the session token can
 * travel in a header. Returns a function that stops listening.
 */
export function watchJobs(onJob: (job: JobDto) => void): () => void {
  const controller = new AbortController();
  const as = asker();
  // Jobs are followed for the profile that asked. When the window changes profile, this stops by itself.
  const forget = onProfileSwitch(() => controller.abort());
  controller.signal.addEventListener('abort', forget, { once: true });
  void (async () => {
    while (!controller.signal.aborted) {
      try {
        const s = await ensureSession();
        const res = await fetch('/api/jobs/stream', { headers: headers(s.token, false, as), signal: controller.signal });
        // The token is no longer good: the server restarted, or (on a paired device) the owner removed this device.
        // The next round asks for the session again, which either gives a new token or sends the device to the pairing screen.
        if (res.status === 401) session = null;
        if (!res.ok || !res.body) throw new Error('stream failed');
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += value;
          let split: number;
          while ((split = buffer.indexOf('\n\n')) !== -1) {
            const block = buffer.slice(0, split);
            buffer = buffer.slice(split + 2);
            const event = /^event: (.*)$/m.exec(block)?.[1];
            const data = /^data: (.*)$/m.exec(block)?.[1];
            if (event === 'job' && data && !controller.signal.aborted) onJob(JSON.parse(data) as JobDto);
          }
        }
      } catch {
        if (controller.signal.aborted) return;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  })();
  return () => controller.abort();
}
