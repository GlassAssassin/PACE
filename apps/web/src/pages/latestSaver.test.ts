import { describe, expect, it } from 'vitest';
import { createLatestSaver } from './latestSaver';

interface Settings {
  enabled: boolean;
  time: string;
  keepRunning: boolean;
}

/** A server whose answers arrive only when the test lets them. */
function slowServer() {
  const calls: Array<{ value: Settings; answer: () => void; refuse: () => void }> = [];
  const send = (value: Settings) =>
    new Promise<Settings>((resolve, reject) => {
      calls.push({ value, answer: () => resolve(value), refuse: () => reject(new Error('no')) });
    });
  return { calls, send };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('saving a setting as it is changed', () => {
  it('sends one save at a time, and then only the newest value that was waiting', async () => {
    const server = slowServer();
    const seen: Array<[Settings, boolean]> = [];
    const saver = createLatestSaver(server.send, { saved: (result, more) => seen.push([result, more]), failed: () => {} });
    const a = { enabled: true, time: '07:30', keepRunning: false };
    const b = { enabled: false, time: '07:30', keepRunning: false };
    const c = { enabled: false, time: '07:30', keepRunning: true };
    saver.save(a);
    saver.save(b);
    saver.save(c);
    await settle();
    // Only the first is on its way. The second was replaced by the third while it waited.
    expect(server.calls.map((call) => call.value)).toEqual([a]);
    expect(saver.busy).toBe(true);
    server.calls[0]!.answer();
    await settle();
    expect(server.calls.map((call) => call.value)).toEqual([a, c]);
    // The first answer is marked as already out of date, so the page leaves the screen alone.
    expect(seen).toEqual([[a, true]]);
    server.calls[1]!.answer();
    await settle();
    expect(seen).toEqual([[a, true], [c, false]]);
    expect(saver.busy).toBe(false);
  });

  it('never lets an older answer undo a newer choice (change the time, then turn the reminder off)', async () => {
    const server = slowServer();
    // The page: what is on screen, and how it follows answers.
    let onScreen: Settings = { enabled: true, time: '18:00', keepRunning: false };
    const saver = createLatestSaver(server.send, {
      saved: (result, more) => {
        if (!more) onScreen = result;
      },
      failed: () => {},
    });
    const change = (next: Settings) => {
      onScreen = next;
      saver.save(next);
    };
    change({ ...onScreen, time: '07:30' });
    change({ ...onScreen, enabled: false });
    await settle();
    // The first save is answered while the second has not been sent yet.
    server.calls[0]!.answer();
    await settle();
    expect(onScreen.enabled).toBe(false);
    // A third change made now starts from what is on screen: the reminder stays off.
    change({ ...onScreen, keepRunning: true });
    for (let i = 1; i < 3; i++) {
      await settle();
      server.calls[i]?.answer();
    }
    await settle();
    expect(server.calls.at(-1)!.value).toEqual({ enabled: false, time: '07:30', keepRunning: true });
    expect(onScreen).toEqual({ enabled: false, time: '07:30', keepRunning: true });
  });

  it('reports a failure only when nothing newer is waiting', async () => {
    const server = slowServer();
    const failed: Settings[] = [];
    const saved: Settings[] = [];
    const saver = createLatestSaver(server.send, { saved: (result) => saved.push(result), failed: (value) => failed.push(value) });
    const a = { enabled: true, time: '07:30', keepRunning: false };
    const b = { enabled: true, time: '08:00', keepRunning: false };
    saver.save(a);
    saver.save(b);
    await settle();
    server.calls[0]!.refuse();
    await settle();
    // The newer one is sent all the same, and the old failure is not shown.
    expect(failed).toEqual([]);
    server.calls[1]!.refuse();
    await settle();
    expect(failed).toEqual([b]);
    expect(saved).toEqual([]);
    // It can be used again afterwards.
    saver.save(a);
    await settle();
    server.calls[2]!.answer();
    await settle();
    expect(saved).toEqual([a]);
  });

  it('still saves a change that was waiting when the page went away, and reports nothing', async () => {
    const server = slowServer();
    const seen: unknown[] = [];
    const saver = createLatestSaver(server.send, { saved: (r) => seen.push(r), failed: (v) => seen.push(v) });
    const a = { enabled: true, time: '07:30', keepRunning: false };
    const b = { ...a, time: '09:00' };
    saver.save(a);
    saver.save(b);
    await settle();
    // The learner moves to another page while the first save is on its way and the second is waiting.
    saver.detach();
    server.calls[0]!.answer();
    await settle();
    // The waiting change is sent all the same.
    expect(server.calls.map((call) => call.value)).toEqual([a, b]);
    server.calls[1]!.refuse();
    await settle();
    // Nobody is left to tell, about the answer or about the failure.
    expect(seen).toEqual([]);
    // Nothing new is accepted from a page that has gone.
    saver.save(a);
    await settle();
    expect(server.calls).toHaveLength(2);
  });
});
