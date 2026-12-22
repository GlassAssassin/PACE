// Per-device capabilities (spec/10 §10.0, spec/08 §8.2): what this browser on this computer can
// do, its measured sound delay, and what the learner agreed to on it. The browser detects and
// reports; the server only stores and hands back. A device is named by a random id the browser
// made for itself; it says nothing about the person.
import type { Hono } from 'hono';
import { DEVICE_KEY, deviceRecordSchema, readDevice, saveDevice } from '@pace/core';
import type { Services } from './services';

export function registerDeviceRoutes(app: Hono, s: Services): void {
  app.get('/api/devices/:key', (c) => {
    const key = c.req.param('key');
    if (!DEVICE_KEY.test(key)) return c.json({ error: 'That is not a device id.' }, 400);
    return c.json({ record: readDevice(s.db, key) });
  });

  app.put('/api/devices/:key', async (c) => {
    const key = c.req.param('key');
    if (!DEVICE_KEY.test(key)) return c.json({ error: 'That is not a device id.' }, 400);
    const parsed = deviceRecordSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'That is not a device record.', issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`) }, 400);
    saveDevice(s.db, key, parsed.data, s.now());
    return c.json({ record: parsed.data });
  });
}
