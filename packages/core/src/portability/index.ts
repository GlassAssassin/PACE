import { eq, profiles, schema, sql, type Db, type Tx } from '@pace/db';
import journal from '../../../db/migrations/meta/_journal.json';
import type { ProfileDto, ProfileExportDocument, ProfileExportDto, ProfileExportRow } from '../api';

/** The single ownership register. A new schema table must be deliberately classified. */
export const PROFILE_TABLE_CLASSIFICATION = {
  profiles: 'profile',
  engine_config: 'global', // Installation engine paths, models and limits; never portable.
  task_instances: 'profile',
  generation_jobs: 'profile',
  ai_call_log: 'profile',
  id_map: 'profile',
  skills: 'profile',
  teachability_reports: 'profile',
  equipment_items: 'profile',
  course_maps: 'profile',
  levels: 'profile',
  units: 'profile',
  nodes: 'profile',
  lessons: 'profile',
  content_versions: 'profile',
  lesson_progress: 'profile',
  attempts: 'profile',
  receipts: 'profile',
  review_cards: 'profile',
  review_logs: 'profile',
  review_sessions: 'profile',
  placement_sessions: 'profile',
  tutor_threads: 'profile',
  tutor_messages: 'profile',
  tutor_notes: 'profile',
  tutor_review_items: 'profile',
  observations: 'profile',
  reports: 'profile',
  replans: 'profile',
  assessments: 'profile',
  learner_profiles: 'profile',
  experiments: 'profile',
  experiment_observations: 'profile',
  adaptations: 'profile',
  fsrs_params: 'profile',
  session_readings: 'profile',
  profile_checks: 'profile',
  profile_probes: 'profile',
  trait_notes: 'profile',
  exams: 'profile',
  exam_attempts: 'profile',
  capstone_submissions: 'profile',
  devices: 'global', // What this computer's browser can do (microphone, MIDI, voices, sound delay); hardware, never portable.
  media_assets: 'profile', // The rows only. The picture files themselves are not part of an export.
  unit_checks: 'profile', // The quick check at the start of a unit: what it asked, the answers and what came of them.
  level_gaps: 'profile', // What a unit's check asked about earlier levels, and what a miss led to.
  course_imports: 'profile', // That a skill's course came from a course file, and when. It goes with its skill.

  remote_access: 'global', // Whether the owner's other devices may reach this installation, and at which address; never portable.
  paired_devices: 'global', // The owner's paired devices (a name and the hash of a secret); they belong to this installation, never portable.
  skill_materials: 'profile', // The learner's own material for a course: what each piece is. The learner's, not the course's. A file's own bytes are not part of an export.
  material_passages: 'profile', // The text read from that material, cut into passages. The learner's, not the course's.
} as const satisfies Record<string, 'profile' | 'global' | { excluded: string }>;

export const PROFILE_EXPORT_SCHEMA = journal.entries.at(-1)!.tag;
export const PROFILE_IMPORT_LIMIT_BYTES = 50 * 1024 * 1024;

interface ColumnInfo {
  name: string;
  notNull: boolean;
  getSQLType(): string;
  columnType: string;
}
interface TableConfig {
  name: string;
  columns: ColumnInfo[];
  foreignKeys: { reference(): { columns: ColumnInfo[]; foreignTable: unknown; foreignColumns: ColumnInfo[] } }[];
}
/** Supplied by the server from @pace/db's existing Drizzle dependency. */
export type GetPortabilityTableConfig = (table: any) => TableConfig;
export interface PortabilityTable {
  name: string;
  columns: ColumnInfo[];
  foreignKeys: { columns: string[]; table: string; foreignColumns: string[] }[];
}

export function portabilityTables(getTableConfig: GetPortabilityTableConfig): PortabilityTable[] {
  return Object.values(schema)
    .filter((value) => typeof value === 'object' && value !== null && Symbol.for('drizzle:IsDrizzleTable') in value)
    .map((table) => {
      const config = getTableConfig(table);
      if (!Object.hasOwn(PROFILE_TABLE_CLASSIFICATION, config.name)) throw new Error(`Unclassified table: ${config.name}`);
      return {
        name: config.name,
        columns: config.columns,
        foreignKeys: config.foreignKeys.map((key) => {
          const ref = key.reference();
          return { columns: ref.columns.map((c) => c.name), table: getTableConfig(ref.foreignTable).name, foreignColumns: ref.foreignColumns.map((c) => c.name) };
        }),
      };
    });
}

const isProfileTable = (name: string) => Object.hasOwn(PROFILE_TABLE_CLASSIFICATION, name)
  && PROFILE_TABLE_CLASSIFICATION[name as keyof typeof PROFILE_TABLE_CLASSIFICATION] === 'profile';
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
export class ProfilePortabilityError extends Error {}
const refuse = (message: string): never => { throw new ProfilePortabilityError(message); };
const DUPLICATE = 'This profile is already on this computer. Delete it first if you want to restore it from the file.';
const rowsOf = (db: Db | Tx, name: string): ProfileExportRow[] => db.all(sql`SELECT * FROM ${sql.identifier(name)} ORDER BY id`);

/** What a row is looked up by: a table, some of its columns, and their values. */
const keyOf = (table: string, columns: string[], values: unknown[]) => JSON.stringify([table, columns, values]);
const anyId = (id: unknown) => keyOf('', ['id'], [id]);

/**
 * Follow incoming declared foreign keys, plus the four legacy ownership links below. Every row is looked at when a
 * row it points to turns out to be owned, and not otherwise, so the time grows with the file and not with its square.
 */
function ownedRows(source: Record<string, ProfileExportRow[]>, tables: PortabilityTable[], profileId: string): Record<string, ProfileExportRow[]> {
  const selected: Record<string, ProfileExportRow[]> = Object.fromEntries(tables.map((t) => [t.name, []]));
  /** The column sets of each table that a foreign key points to. */
  const pointedTo = new Map<string, Map<string, string[]>>();
  for (const table of tables) for (const key of table.foreignKeys) {
    const sets = pointedTo.get(key.table) ?? new Map<string, string[]>();
    pointedTo.set(key.table, sets.set(key.foreignColumns.join(), key.foreignColumns));
  }
  const owned = new Set<string>();
  const waiting = new Map<string, (() => void)[]>();
  const todo: { table: string; row: ProfileExportRow }[] = [];
  const wait = (key: string, look: () => void) => {
    const others = waiting.get(key);
    if (others) others.push(look);
    else waiting.set(key, [look]);
  };
  const own = (key: string) => {
    if (owned.has(key)) return;
    owned.add(key);
    for (const look of waiting.get(key) ?? []) look();
    waiting.delete(key);
  };
  for (const row of source.profiles ?? []) if (row.id === profileId) todo.push({ table: 'profiles', row });
  for (const table of tables) for (const row of source[table.name] ?? []) {
    if (table.name === 'profiles' || (Object.hasOwn(row, 'profile_id') && row.profile_id !== profileId)) continue;
    let taken = false;
    const take = () => {
      if (!taken) todo.push({ table: table.name, row });
      taken = true;
    };
    // task_instances, generation_jobs and ai_call_log have no declared profile FK.
    if (row.profile_id === profileId) {
      take();
      continue;
    }
    for (const key of table.foreignKeys) if (key.columns.every((c) => row[c] !== null)) wait(keyOf(key.table, key.foreignColumns, key.columns.map((c) => row[c])), take);
    // id_map has polymorphic scope/entity IDs and no declared FKs at all.
    if (table.name === 'id_map') {
      const both = [anyId(row.scope_id), anyId(row.entity_id)];
      for (const key of both) wait(key, () => { if (both.every((k) => owned.has(k))) take(); });
    }
  }
  for (let next = todo.pop(); next; next = todo.pop()) {
    const { table, row } = next;
    selected[table]!.push(row);
    own(anyId(row.id));
    for (const columns of pointedTo.get(table)?.values() ?? []) own(keyOf(table, columns, columns.map((c) => row[c])));
  }
  for (const rows of Object.values(selected)) rows.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return selected;
}

export function exportProfile(db: Db, metadata: PortabilityTable[], profileId: string, appVersion: string, now = Date.now()): ProfileExportDto {
  return db.transaction((tx) => {
    if (!tx.select().from(profiles).where(eq(profiles.id, profileId)).get()) return refuse('No such profile.');
    const tables = metadata.filter((t) => isProfileTable(t.name));
    const source = Object.fromEntries(tables.map((t) => [t.name, rowsOf(tx, t.name)]));
    const owned = ownedRows(source, tables, profileId);
    for (const row of owned.ai_call_log ?? []) { row.request_ref = null; row.response_ref = null; }
    const json: ProfileExportDocument = { format: 'pace-profile-export', formatVersion: 1, schema: PROFILE_EXPORT_SCHEMA, exportedAt: new Date(now).toISOString(), appVersion, profileId, tables: owned };
    return { json, passportMd: learnerPassport(json), filename: `pace-profile-${profileId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100)}` };
  });
}

const mdText = (value: unknown) => String(value ?? '').replace(/[\\`*_{}[\]<>#!|]/g, '\\$&').replace(/[\r\n]+/g, ' ');
const groupBy = (rows: ProfileExportRow[] | undefined, column: string) => {
  const groups = new Map<unknown, ProfileExportRow[]>();
  for (const row of rows ?? []) {
    const group = groups.get(row[column]);
    if (group) group.push(row);
    else groups.set(row[column], [row]);
  }
  return (value: unknown): ProfileExportRow[] => groups.get(value) ?? [];
};
export function learnerPassport(doc: ProfileExportDocument): string {
  const live = (doc.tables.nodes ?? []).filter((n) => n.state !== 'retired');
  const [ideasOf, ideasIn, mapsOf, levelsOf] = [groupBy(live, 'skill_id'), groupBy(live, 'level_id'), groupBy(doc.tables.course_maps, 'skill_id'), groupBy(doc.tables.levels, 'map_id')];
  const lines = ['# Learner Passport', '', `Name: ${mdText(doc.tables.profiles?.[0]?.display_name)}`, `Exported: ${doc.exportedAt}`, '', '## Skills', ''];
  for (const skill of doc.tables.skills ?? []) {
    lines.push(`### ${mdText(skill.title)}`, '');
    const ideas = ideasOf(skill.id);
    const mastered = ideas.filter((n) => n.state === 'mastered').length;
    const notStarted = ideas.filter((n) => n.state === 'untouched' || n.state === 'frontier').length;
    lines.push(`${mastered} ideas mastered, ${ideas.length - mastered - notStarted} in progress, ${notStarted} not started.`, '');
    const maps = mapsOf(skill.id);
    const currentMap = maps.find((m) => m.status === 'approved') ?? maps.at(-1);
    for (const level of [...(currentMap ? levelsOf(currentMap.id) : [])].sort((a, b) => Number(a.order) - Number(b.order))) {
      const ideas = ideasIn(level.id);
      const mastered = ideas.filter((n) => n.state === 'mastered').length;
      const notStarted = ideas.filter((n) => n.state === 'untouched' || n.state === 'frontier').length;
      lines.push(`- ${mdText(level.name)}: ${mastered} ideas mastered, ${ideas.length - mastered - notStarted} in progress, ${notStarted} not started.`);
    }
    lines.push('');
  }
  if (!doc.tables.skills?.length) lines.push('No skills yet.', '');
  lines.push(`Reviews done: ${doc.tables.review_logs?.length ?? 0}.`, '', '## How you learn', '');
  const learner = [...(doc.tables.learner_profiles ?? [])].sort((a, b) => Number(b.version) - Number(a.version))[0];
  lines.push(typeof learner?.summary_md === 'string' ? learner.summary_md : 'No summary yet.', '');
  if (typeof learner?.playbook_json === 'string') {
    const book = JSON.parse(learner.playbook_json) as { directives?: { text: string }[]; accommodation_notes?: string[] };
    lines.push('### Your playbook', '', ...(book.directives ?? []).map((d) => `- ${mdText(d.text)}`), ...(book.accommodation_notes ?? []).map((n) => `- ${mdText(n)}`), '');
  }
  lines.push('## About the files', '', 'The JSON file contains this profile and its stored learning data: skills, course maps, lessons, answers, receipts, reviews, conversations, activities, experiments, notes and background-work history.', '', 'AI call log rows are included, but their request and response body references are set to null. The body files expire after 30 days and are not included. Pictures you uploaded are files, and they are not included either: the JSON file lists each one (its size, type and date) but not the picture itself, so a restored profile shows that a picture was there and cannot show it. Drawings are different: they are stored as strokes inside your answers, so they are included. Installation settings, session tokens, credentials, other profiles and external files are not included.', '', 'Keep the JSON file to restore this profile in PACE on the same schema version. This Passport is a readable summary, not a restore file.', '');
  return lines.join('\n');
}

/** References whose schema columns intentionally lack SQL foreign keys. These are checked
 * too: e.g. a forged lesson.current_version_id must never expose another profile's lesson. */
const LEGACY_REFERENCES: Record<string, Record<string, string>> = {
  ai_call_log: { task_instance_id: 'task_instances' },
  teachability_reports: { task_instance_id: 'task_instances' },
  course_maps: { task_instance_id: 'task_instances' },
  lessons: { current_version_id: 'content_versions' },
  content_versions: { created_by_task_instance: 'task_instances' },
  lesson_progress: { content_version_id: 'content_versions' },
  attempts: { lesson_id: 'lessons', content_version_id: 'content_versions' },
  receipts: { attempt_id: 'attempts', content_version_id: 'content_versions' },
  review_cards: { content_version_id: 'content_versions' },
  review_logs: { receipt_id: 'receipts' },
  placement_sessions: { map_id: 'course_maps', content_version_id: 'content_versions' },
  tutor_threads: { lesson_id: 'lessons' },
  tutor_review_items: { lesson_id: 'lessons', card_id: 'review_cards' },
  observations: { lesson_id: 'lessons' },
  reports: { lesson_id: 'lessons', content_version_id: 'content_versions', replacement_version_id: 'content_versions' },
  profile_checks: { session_id: 'review_sessions', probe_id: 'profile_probes' },
  level_gaps: { check_id: 'unit_checks' },
  profile_probes: { current_version_id: 'content_versions' },
  exams: { current_version_id: 'content_versions' },
  exam_attempts: { exam_id: 'exams', exam_version_id: 'content_versions' },
  capstone_submissions: { exam_id: 'exams', brief_version_id: 'content_versions' },
  media_assets: { lesson_id: 'lessons', attempt_id: 'attempts' },
};
const REFERENCE_KINDS: Record<string, string> = { content: 'content_versions', profile: 'profiles', skill: 'skills', lesson: 'lessons', placement: 'placement_sessions', attempt: 'attempts', learner_profile: 'learner_profiles', replan: 'replans', job: 'generation_jobs', lesson_rewrite: 'lessons', exam: 'exams', transfer: 'nodes', review_item: 'tutor_review_items', unit_check: 'unit_checks', probe: 'profile_probes', gap_level: 'skills' };
function validateLegacyReferences(doc: ProfileExportDocument): void {
  const ids = new Map(Object.entries(doc.tables).map(([name, rows]) => [name, new Set(rows.map((r) => r.id))]));
  const has = (table: string, value: unknown) => typeof value === 'string' && !!ids.get(table)?.has(value);
  for (const [name, columns] of Object.entries(LEGACY_REFERENCES)) for (const row of doc.tables[name] ?? []) {
    for (const [column, target] of Object.entries(columns)) if (row[column] !== null && !has(target, row[column])) refuse('A reference in ' + name + '.' + column + ' points outside this file.');
  }
  for (const row of doc.tables.content_versions ?? []) {
    // Who owns a version depends on what it is: a lesson, a placement sitting, an exam or capstone brief, the
    // concept a transfer question is about, or (for proof questions) a replan.
    const owners: Record<string, string> = { lesson: 'lessons', placement: 'placement_sessions', exam: 'exams', capstone: 'exams', transfer: 'nodes', proof: 'replans', review_item: 'tutor_review_items', pretest: 'unit_checks', probe: 'profile_probes' };
    const target = owners[String(row.kind)];
    if (!target) refuse('A content version of an unknown kind cannot be imported.');
    const owner = row.kind === 'proof' ? String(row.owner_id).split('.')[0] : row.owner_id;
    if (!has(target!, owner)) refuse('A content owner points outside this file.');
  }
  for (const name of ['task_instances', 'generation_jobs']) for (const row of doc.tables[name] ?? []) {
    // Engine checks refer to the installation's fixed engine, but restore no global row.
    if (row.ref_kind === 'engine' && row.ref_id === 'default') continue;
    // Skill deletion retains finished task history, whose old references may dangle.
    // Only work that could resume needs a live target. It is not started on import.
    if (row.status !== 'queued' && row.status !== 'running' && row.status !== 'paused') continue;
    const target = REFERENCE_KINDS[String(row.ref_kind)];
    if (name === 'task_instances' && row.job_id !== null && !has('generation_jobs', row.job_id)) refuse('A work job points outside this file.');
    if (!target || !has(target, row.ref_id)) refuse('A work reference in ' + name + ' points outside this file.');
  }
}

const PROFILE_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const ROW_ID = /^[\w-]{1,64}$/;

function validateDocument(input: unknown, metadata: PortabilityTable[]): ProfileExportDocument {
  if (!record(input) || input.format !== 'pace-profile-export') return refuse('This is not a PACE profile export file.');
  if (input.formatVersion !== 1) return refuse('This export format version is not supported.');
  if (input.schema !== PROFILE_EXPORT_SCHEMA) {
    const incoming = typeof input.schema === 'string' ? input.schema : '';
    const index = journal.entries.findIndex((e) => e.tag === incoming);
    const direction = index >= 0 || (/^\d+_/.test(incoming) && Number.parseInt(incoming, 10) < Number.parseInt(PROFILE_EXPORT_SCHEMA, 10))
      ? 'This installation is newer than the file.'
      : /^\d+_/.test(incoming) && Number.parseInt(incoming, 10) > Number.parseInt(PROFILE_EXPORT_SCHEMA, 10)
        ? 'The file is newer than this installation.' : 'The schema versions differ; their order is unknown.';
    return refuse(`${direction} Both must be on the same version to import (file: ${incoming || 'missing'}; this computer: ${PROFILE_EXPORT_SCHEMA}).`);
  }
  if (typeof input.profileId !== 'string' || !input.profileId || typeof input.exportedAt !== 'string' || !Number.isFinite(Date.parse(input.exportedAt)) || typeof input.appVersion !== 'string' || !record(input.tables)) return refuse('The export file has an invalid header or tables.');
  // Ids become parts of file names (a backup's, a picture's folder), so only what the app itself could have made is taken.
  if (!PROFILE_ID.test(input.profileId)) return refuse('The export file has an invalid profile id.');
  const allowed = metadata.filter((t) => isProfileTable(t.name));
  for (const name of Object.keys(input.tables)) if (!isProfileTable(name)) return refuse(`The table "${name}" is not profile data and cannot be imported.`);
  for (const table of allowed) {
    const rows = input.tables[table.name];
    if (!Array.isArray(rows)) return refuse(`The export must include a row list for ${table.name}.`);
    const ids = new Set<string>();
    for (const row of rows) {
      if (!record(row)) return refuse(`Invalid row in ${table.name}.`);
      const columns = new Set(table.columns.map((c) => c.name));
      for (const key of Object.keys(row)) if (!columns.has(key)) return refuse(`Unknown column "${key}" in ${table.name}.`);
      for (const column of table.columns) {
        const value = row[column.name];
        if (value === undefined || (value === null && column.notNull)) return refuse(`Missing value for ${table.name}.${column.name}.`);
        if (value === null) continue;
        const type = column.getSQLType();
        if ((type === 'text' && typeof value !== 'string') || (type === 'integer' && (typeof value !== 'number' || !Number.isSafeInteger(value))) || (type === 'real' && (typeof value !== 'number' || !Number.isFinite(value)))) return refuse(`Invalid value for ${table.name}.${column.name}.`);
        if (column.columnType === 'SQLiteTextJson') {
          try { JSON.parse(String(value)); } catch { return refuse(`Invalid JSON in ${table.name}.${column.name}.`); }
        }
      }
      if (typeof row.id !== 'string' || !row.id || ids.has(row.id)) return refuse('The export contains a missing or repeated row id.');
      if (!ROW_ID.test(row.id)) return refuse('The export contains an invalid row id.');
      ids.add(row.id);
      if (Object.hasOwn(row, 'profile_id') && row.profile_id !== input.profileId) return refuse('Every row must belong to the profile in this file.');
      if (table.name === 'ai_call_log' && (row.request_ref !== null || row.response_ref !== null)) return refuse('AI call body references must be null in an export file.');
    }
  }
  const doc = input as unknown as ProfileExportDocument;
  if (doc.tables.profiles?.length !== 1 || doc.tables.profiles[0]?.id !== doc.profileId) return refuse('The file must contain only its own profile.');
  for (const table of allowed) for (const key of table.foreignKeys) {
    const parents = new Set((isProfileTable(key.table) ? doc.tables[key.table] ?? [] : []).map((parent) => keyOf(key.table, key.foreignColumns, key.foreignColumns.map((c) => parent[c]))));
    for (const row of doc.tables[table.name]!) if (key.columns.every((c) => row[c] !== null) && !parents.has(keyOf(key.table, key.foreignColumns, key.columns.map((c) => row[c])))) return refuse(`A foreign key in ${table.name} points outside this file.`);
  }
  validateLegacyReferences(doc);
  const owned = ownedRows(doc.tables, allowed, doc.profileId);
  for (const table of allowed) if (owned[table.name]!.length !== doc.tables[table.name]!.length) return refuse(`A row in ${table.name} does not belong to this profile.`);
  return doc;
}

/** Validate first, then insert whole storage rows without executing any imported content. */
export function importProfile(db: Db, metadata: PortabilityTable[], input: unknown): ProfileDto {
  const doc = validateDocument(input, metadata);
  try {
    return db.transaction((tx) => {
      const tables = metadata.filter((t) => isProfileTable(t.name));
      const existingIds = new Set(metadata.flatMap((table) => tx.all<{ id: string }>(sql`SELECT id FROM ${sql.identifier(table.name)}`)).map((r) => r.id));
      for (const table of tables) for (const row of doc.tables[table.name]!) {
        if (existingIds.has(String(row.id))) return refuse(DUPLICATE);
      }
      // All foreign keys were checked against the file. Defer their SQL enforcement so even
      // future cycles can be restored atomically without disabling FK enforcement.
      tx.run(sql`PRAGMA defer_foreign_keys = ON`);
      for (const table of tables) for (const row of doc.tables[table.name]!) {
        tx.run(sql`INSERT INTO ${sql.identifier(table.name)} (${sql.join(table.columns.map((c) => sql.identifier(c.name)), sql`, `)}) VALUES (${sql.join(table.columns.map((c) => sql`${row[c.name]}`), sql`, `)})`);
      }
      // The engine's wording of a suggestion is not taken from a file: it is shown as checked by the app, and a file's
      // has not been. The app's own wording stands, and the engine is asked again when the learner next looks.
      tx.run(sql`UPDATE adaptations SET wording_json = NULL WHERE profile_id = ${doc.profileId}`);
      // The same for the reply to a note, and for the facts kept with it: a file could say anything there. The app writes its own
      // reply afresh from what it has recorded, when the learner next looks.
      tx.run(sql`UPDATE trait_notes SET reply_json = NULL WHERE profile_id = ${doc.profileId}`);
      // Work that was waiting goes on, but in the queue like any other. A job that says it makes no AI call is started at once
      // whatever else is running, and a file's word is not enough for that. A check of the engine is this computer's business.
      tx.run(sql`UPDATE generation_jobs SET reserved_calls = MAX(1, reserved_calls) WHERE profile_id = ${doc.profileId} AND status IN ('queued', 'running', 'paused')`);
      tx.run(sql`UPDATE generation_jobs SET status = 'cancelled' WHERE profile_id = ${doc.profileId} AND ref_kind = 'engine' AND status IN ('queued', 'running', 'paused')`);
      const p = tx.select().from(profiles).where(eq(profiles.id, doc.profileId)).get()!;
      return { id: p.id, displayName: p.displayName, ageRange: p.ageRange, instructionLanguage: p.instructionLanguage, timezone: p.timezone, dailyMinutesDefault: p.dailyMinutesDefault, settings: p.settings, createdAt: p.createdAt };
    });
  } catch (error) {
    if (error instanceof ProfilePortabilityError) throw error;
    return refuse('The file could not be restored because its rows conflict or are invalid. Nothing was imported.');
  }
}
