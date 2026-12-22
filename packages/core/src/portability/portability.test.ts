import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { engineConfig, eq, idMap, openDb, profiles, schema, skills, stamp, type OpenedDb } from '@pace/db';
import { exportProfile, importProfile, portabilityTables, PROFILE_TABLE_CLASSIFICATION, type GetPortabilityTableConfig } from './index';

const { getTableConfig } = createRequire(import.meta.resolve('@pace/db'))('drizzle-orm/sqlite-core') as { getTableConfig: GetPortabilityTableConfig };
const metadata = portabilityTables(getTableConfig);
let opened: OpenedDb;
let profileId: string;
beforeEach(() => {
  opened = openDb(':memory:');
  const meta = stamp();
  profileId = meta.id;
  opened.db.insert(profiles).values({ ...meta, displayName: 'Ada', ageRange: '18_29', instructionLanguage: 'English', timezone: 'UTC', dailyMinutesDefault: 30, settings: {} }).run();
});
afterEach(() => opened.close());

describe('portability ownership', () => {
  it('requires a classification for every exported schema table', () => {
    const names = Object.values(schema).filter((v) => typeof v === 'object' && v !== null && Symbol.for('drizzle:IsDrizzleTable') in v).map((v) => getTableConfig(v).name);
    expect(Object.keys(PROFILE_TABLE_CLASSIFICATION).sort()).toEqual(names.sort());
    expect(metadata.map((t) => t.name).sort()).toEqual(names.sort());
  });

  it('exports an empty profile with every profile table and a plain Passport', () => {
    const out = exportProfile(opened.db, metadata, profileId, 'test', 0);
    expect(Object.keys(out.json.tables).sort()).toEqual(Object.entries(PROFILE_TABLE_CLASSIFICATION).filter(([, value]) => value === 'profile').map(([name]) => name).sort());
    expect(out.json.tables.profiles).toHaveLength(1);
    expect(out.json.tables.engine_config).toBeUndefined();
    expect(out.passportMd).toContain('No skills yet.');
    expect(out.passportMd).toContain('No summary yet.');
    expect(out.passportMd).toContain('Reviews done: 0.');
    expect(out.json.exportedAt).toBe('1970-01-01T00:00:00.000Z');
  });

  it('handles scoped id_map ownership manually and refuses an unrelated map row', () => {
    const skill = stamp();
    opened.db.insert(skills).values({ ...skill, profileId, title: 'Example', requestText: 'Example', goal: '', targetLevel: null, deadline: null, dailyMinutes: 30, daysPerWeek: 5, equipmentReported: '', priorExperience: '', status: 'intake' }).run();
    const mapping = stamp();
    opened.db.insert(idMap).values({ ...mapping, scopeKind: 'profile', scopeId: profileId, modelKey: 's1', entityId: skill.id }).run();
    opened.db.insert(idMap).values({ ...stamp(), scopeKind: 'profile', scopeId: 'unrelated', modelKey: 's1', entityId: skill.id }).run();
    const doc = exportProfile(opened.db, metadata, profileId, 'test').json;
    expect(doc.tables.id_map).toHaveLength(1);
    expect(doc.tables.id_map![0]!.id).toBe(mapping.id);
    opened.db.delete(idMap).run();
    opened.db.delete(profiles).where(eq(profiles.id, profileId)).run();
    const malicious = structuredClone(doc);
    malicious.tables.id_map![0]!.scope_id = 'unrelated';
    expect(() => importProfile(opened.db, metadata, malicious)).toThrow(/does not belong/);
    expect(opened.db.select().from(profiles).all()).toEqual([]);
    expect(importProfile(opened.db, metadata, doc).id).toBe(profileId);
    expect(exportProfile(opened.db, metadata, profileId, 'test').json.tables).toEqual(doc.tables);
  });

  it('refuses an id that collides with a global row without altering it', () => {
    opened.db.insert(engineConfig).values({ ...stamp(), id: '01HZX5N6Q7R8S9T0V1W2X3Y4Z5', adapter: 'mock', tierMap: { deep: 'mock', standard: 'mock', fast: 'mock' }, concurrency: 1, dailyCallCap: 10, dailyOutputTokenCap: 1000 }).run();
    const doc = exportProfile(opened.db, metadata, profileId, 'test').json;
    opened.db.delete(profiles).run();
    doc.profileId = '01HZX5N6Q7R8S9T0V1W2X3Y4Z5';
    doc.tables.profiles![0]!.id = '01HZX5N6Q7R8S9T0V1W2X3Y4Z5';
    expect(() => importProfile(opened.db, metadata, doc)).toThrow(/already on this computer/);
    expect(opened.db.select().from(engineConfig).all()).toHaveLength(1);
    expect(opened.db.select().from(profiles).all()).toEqual([]);
  });
});
