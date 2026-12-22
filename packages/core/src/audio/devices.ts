// Stored device records (spec/10 §10.0): one row per browser, validated every time it is read.
import { desc, devices, eq, stamp, type Db, type Tx } from '@pace/db';
import { deviceRecordSchema, summarizeDevice, type DeviceRecord, type DeviceSummary } from './capabilities';

export const DEVICE_KEY = /^[A-Za-z0-9_-]{8,64}$/;

/** The stored record of one device; null when there is none, or when what is stored no longer fits the schema. */
export function readDevice(db: Db | Tx, deviceKey: string): DeviceRecord | null {
  const row = db.select().from(devices).where(eq(devices.deviceKey, deviceKey)).get();
  const parsed = row ? deviceRecordSchema.safeParse(row.record) : null;
  return parsed?.success ? parsed.data : null;
}

/** Stores what a device reported. One row per device, replaced each time. */
export function saveDevice(db: Db | Tx, deviceKey: string, record: DeviceRecord, now: number): void {
  const existing = db.select({ id: devices.id }).from(devices).where(eq(devices.deviceKey, deviceKey)).get();
  if (existing) db.update(devices).set({ record, updatedAt: now }).where(eq(devices.id, existing.id)).run();
  else db.insert(devices).values({ ...stamp(now), deviceKey, record }).run();
}

/** The device seen most recently, summarized for a generation task (spec/08 §8.2). Null when none has reported. */
export function latestDeviceSummary(db: Db | Tx): DeviceSummary | null {
  for (const row of db.select().from(devices).orderBy(desc(devices.updatedAt)).limit(5).all()) {
    const parsed = deviceRecordSchema.safeParse(row.record);
    if (parsed.success) return summarizeDevice(parsed.data);
  }
  return null;
}
