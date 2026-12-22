// What this browser on this computer can do (spec/10 §10.0, spec/08 §8.2): detected here, stored by
// the server per device, and detected again every time an activity starts. Detection asks for no
// permission: it reads what the browser will say without one. Permission is asked for only when
// the learner starts something that needs it.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import type { AssetsDto } from '@pace/core';
import { missingRequirements, NO_CALIBRATION, NO_CONSENTS, voicesByLanguage, type DeviceCapabilities, type DeviceRecord, type MissingRequirement } from '@pace/core/audio';
import { api } from '../api';
import { fakeInput, hasWebSpeech, listVoices, localSpeechAvailable, midiSupport, reportedOutputMs } from './io';

const KEY = 'pace.device';

/** A random id this browser keeps for itself. It names the device to the app's own server and says nothing about the person. */
export function deviceKey(): string {
  let key: string | null = null;
  try {
    key = localStorage.getItem(KEY);
  } catch {
    key = null;
  }
  if (key && /^[A-Za-z0-9_-]{8,64}$/.test(key)) return key;
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  key = `d-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
  try {
    localStorage.setItem(KEY, key);
  } catch {
    /* Private browsing: the id lasts for this visit only. */
  }
  return key;
}

const browserName = (): DeviceCapabilities['browser'] => {
  const ua = navigator.userAgent;
  if (/firefox/i.test(ua)) return 'firefox';
  if (/chrome|chromium|edg\//i.test(ua)) return 'chromium';
  return /safari/i.test(ua) ? 'safari' : 'other';
};

async function microphone(): Promise<DeviceCapabilities['mic']> {
  if (!navigator.mediaDevices?.getUserMedia) return 'unsupported';
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    if (!devices.some((d) => d.kind === 'audioinput')) return 'absent';
  } catch {
    /* Carry on: the permission state still says something. */
  }
  try {
    const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
    return status.state === 'granted' ? 'granted' : status.state === 'denied' ? 'denied' : 'prompt';
  } catch {
    return 'prompt';
  }
}

async function midi(): Promise<Pick<DeviceCapabilities, 'midi' | 'midi_inputs'>> {
  const support = midiSupport();
  if (support !== 'supported') return { midi: support, midi_inputs: [] };
  try {
    const status = await navigator.permissions.query({ name: 'midi' as PermissionName });
    if (status.state === 'denied') return { midi: 'denied', midi_inputs: [] };
    if (status.state !== 'granted') return { midi: 'prompt', midi_inputs: [] };
    // Already allowed: the keyboards can be listed without asking anything.
    const access = await navigator.requestMIDIAccess();
    const inputs = [...access.inputs.values()].map((i) => i.name ?? 'MIDI input').slice(0, 16);
    return { midi: inputs.length > 0 ? 'ready' : 'no_devices', midi_inputs: inputs };
  } catch {
    return { midi: 'prompt', midi_inputs: [] };
  }
}

/** Reads what this device can do right now. `languages` are the ones an activity is about to use. */
export async function detectCapabilities(languages: readonly string[] = []): Promise<DeviceCapabilities> {
  const wanted = [...new Set([navigator.language || 'en-US', ...languages])];
  const [mic, midiState, voices, local] = await Promise.all([
    microphone(),
    midi(),
    listVoices(),
    Promise.all(wanted.map(async (lang) => ((await localSpeechAvailable(lang)) ? lang : null))),
  ]);
  const detected: DeviceCapabilities = {
    mic,
    audio_out: typeof AudioContext !== 'undefined',
    audio_worklet: typeof AudioWorkletNode !== 'undefined',
    ...midiState,
    browser: browserName(),
    stt: { web_speech_local: local.filter((l): l is string => l !== null), web_speech_cloud: hasWebSpeech() },
    tts: voicesByLanguage(voices),
    // Tier 1 (transcript, pauses, pace) is all this version runs.
    pronunciation_tier: 1,
    webgpu: 'gpu' in navigator,
    reported_output_ms: reportedOutputMs(),
  };
  // A test's stand-in device is laid over what was found.
  return { ...detected, ...(fakeInput()?.capabilities ?? {}) };
}

/** A language's own everyday name ("Spanish"), for messages. */
export function languageName(tag: string): string {
  try {
    return new Intl.DisplayNames([navigator.language || 'en'], { type: 'language' }).of(tag.split('-')[0]!) ?? tag;
  } catch {
    return tag;
  }
}

/**
 * How many changes the learner has made on this device since the page opened. A detection that began
 * before a change read the record as it was before it, so it must neither store nor show what it read.
 */
let changes = 0;
/** The save of the learner's last change, while it is on its way. A detection waits for it, so it never reads the record from before it. */
let saving: Promise<unknown> = Promise.resolve();

async function load(languages: readonly string[]): Promise<DeviceRecord> {
  const key = deviceKey();
  await saving;
  const began = changes;
  const [capabilities, stored] = await Promise.all([detectCapabilities(languages), api.device(key).catch(() => ({ record: null }))]);
  // Languages found local before stay known: detection only asks about the ones in use now.
  const known = new Set([...(stored.record?.capabilities.stt.web_speech_local ?? []), ...capabilities.stt.web_speech_local]);
  const record: DeviceRecord = {
    capabilities: fakeInput() ? capabilities : { ...capabilities, stt: { ...capabilities.stt, web_speech_local: [...known].slice(0, 60) } },
    calibration: stored.record?.calibration ?? NO_CALIBRATION,
    consents: stored.record?.consents ?? NO_CONSENTS,
  };
  // The server keeps the newest picture, for the lesson builder and for the next visit.
  // Not when the learner changed something meanwhile: this picture is older than what they chose.
  if (began === changes && JSON.stringify(record) !== JSON.stringify(stored.record)) await api.saveDevice(key, record).catch(() => undefined);
  return record;
}

export interface Device {
  record: DeviceRecord | undefined;
  loading: boolean;
  /** Detects again: a permission may have changed, a keyboard may have been plugged in. */
  refresh(): Promise<DeviceRecord | undefined>;
  /** Changes the calibration or the consents, and stores it. */
  update(change: Partial<Pick<DeviceRecord, 'calibration' | 'consents'>> & { capabilities?: Partial<DeviceCapabilities> }): Promise<void>;
}

/**
 * This device's record. Every component that asks detects afresh when it appears (`staleTime` 0),
 * which is how a capability is checked again when an activity starts.
 */
export function useDevice(languages: readonly string[] = []): Device {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['device'], queryFn: () => load(languages), staleTime: 0, gcTime: 0, refetchOnWindowFocus: true });
  const refresh = useCallback(async () => (await query.refetch()).data, [query]);
  const update = useCallback<Device['update']>(
    async (change) => {
      // A detection still under way (every page that asks starts one, and so does coming back to the window) read
      // the record before this change. Its answer is dropped, so it cannot put the old consent or delay back.
      changes++;
      const changed = (current: DeviceRecord): DeviceRecord => ({ capabilities: { ...current.capabilities, ...(change.capabilities ?? {}) }, calibration: change.calibration ?? current.calibration, consents: change.consents ?? current.consents });
      // Put in place before anything is waited for, so that what the learner chose is what every reader sees next.
      // (Cancelling a detection goes back to the record as it was last set by hand, which is now this one.)
      const have = qc.getQueryData<DeviceRecord>(['device']);
      if (have) qc.setQueryData(['device'], changed(have));
      await qc.cancelQueries({ queryKey: ['device'], exact: true });
      const next = changed(qc.getQueryData<DeviceRecord>(['device']) ?? (await load(languages)));
      qc.setQueryData(['device'], next);
      const save = api.saveDevice(deviceKey(), next);
      saving = save.catch(() => undefined);
      await save;
    },
    [qc, languages],
  );
  return { record: query.data, loading: query.isLoading, refresh, update };
}

/** What an activity needs that this device does not have right now. Empty when it can start. Undefined while still checking. */
export function useMissing(requires: readonly string[], device: Device): MissingRequirement[] | undefined {
  const needsModel = requires.some((r) => r.startsWith('model:'));
  const assets = useQuery({ queryKey: ['assets'], queryFn: api.assets, enabled: needsModel, staleTime: 0 });
  if (!device.record || (needsModel && !assets.data)) return undefined;
  const present = ((assets.data as AssetsDto | undefined)?.assets ?? []).filter((a) => a.state === 'present').map((a) => a.id);
  return missingRequirements(requires, { device: device.record, assets: present, languageName });
}
