// Settings → Sound and speech (spec/10 §10.0, §10.2 to §10.4). What this device can do, checked
// afresh each time the page opens; the two things that would send sound or words online, both off
// until turned on here; and the one-time sound check.
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { CLOUD_SPEECH_LABEL, PRONUNCIATION_TIERS, REMOTE_VOICE_LABEL, type DeviceCapabilities } from '@pace/core/audio';
import { languageName, useDevice } from '../audio/device';
import { connectMidi, listVoices } from '../audio/io';
import { SoundCheck } from '../audio/SoundCheck';
import { Badge, Button, Card, Notice } from '../ui';

const MIC: Record<DeviceCapabilities['mic'], [string, 'ok' | 'neutral' | 'warn']> = {
  granted: ['Allowed', 'ok'],
  prompt: ['The browser will ask when an activity first needs it', 'neutral'],
  denied: ['Blocked. Allow it in the browser’s site settings (the icon at the left of the address bar)', 'warn'],
  absent: ['None found', 'warn'],
  unsupported: ['This browser can’t use one', 'warn'],
};
const MIDI: Record<DeviceCapabilities['midi'], [string, 'ok' | 'neutral' | 'warn']> = {
  ready: ['Connected', 'ok'],
  prompt: ['The browser will ask when you connect a keyboard', 'neutral'],
  no_devices: ['No keyboard is connected', 'neutral'],
  denied: ['Blocked. Allow MIDI in the browser’s site settings', 'warn'],
  needs_addon: ['Firefox asks to install a small add-on before a website may use a MIDI keyboard. Allow it when asked, or use Edge or Chrome', 'neutral'],
  unsupported: ['This browser has no MIDI support. Use Edge or Chrome for keyboard play-along; one note at a time can be played to the microphone instead', 'warn'],
};

const languages = (counts: Record<string, number>): string => {
  const names = [...new Set(Object.entries(counts).filter(([, n]) => n > 0).map(([lang]) => languageName(lang)))].sort();
  return names.length === 0 ? 'None' : names.length > 12 ? `${names.slice(0, 12).join(', ')} and ${names.length - 12} more` : names.join(', ');
};

function Row({ label, value, tone = 'neutral', children }: { label: string; value: string; tone?: 'ok' | 'neutral' | 'warn'; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 border-b border-line py-3 last:border-0">
      <dt className="font-semibold">{label}</dt>
      <dd className="max-w-xl text-right">
        {tone === 'neutral' ? value : <Badge tone={tone}>{value}</Badge>}
        {children}
      </dd>
    </div>
  );
}

export function SoundTab() {
  const device = useDevice();
  const voices = useQuery({ queryKey: ['voices'], queryFn: listVoices, staleTime: 60_000 });
  const [busy, setBusy] = useState(false);
  // A box the learner has just ticked or cleared, until the device's record says the same. The record is changed a
  // moment after the click (it is stored first), and a box must show what was clicked in the same moment.
  const [chosen, setChosen] = useState<Partial<Record<'cloud_speech' | 'remote_voices', boolean>>>({});
  if (!device.record) return <p className="text-muted">Checking what this device can do…</p>;
  const { capabilities: c } = device.record;
  const consents = { ...device.record.consents, ...chosen };
  const consent = (key: 'cloud_speech' | 'remote_voices', value: boolean) => {
    setChosen((was) => ({ ...was, [key]: value }));
    // Stored or not, the record is the truth again afterwards: a change that could not be stored is shown as it was.
    void device
      .update({ consents: { ...consents, [key]: value } })
      .catch(() => undefined)
      .finally(() => setChosen({}));
  };
  const tier = PRONUNCIATION_TIERS.find((t) => t.tier === c.pronunciation_tier) ?? PRONUNCIATION_TIERS[0];
  const localSpeech = c.stt.web_speech_local.length > 0 ? [...new Set(c.stt.web_speech_local.map(languageName))].join(', ') : 'None on this device';

  return (
    <div className="space-y-5" data-testid="sound-settings">
      <Card
        title="What this device can do"
        action={
          <Button
            size="sm"
            disabled={busy}
            data-testid="detect-again"
            onClick={() => {
              setBusy(true);
              void device.refresh().finally(() => setBusy(false));
            }}
          >
            {busy ? 'Checking…' : 'Check again'}
          </Button>
        }
      >
        <p className="mb-2 text-sm text-muted">Checked each time this page opens and again whenever an activity starts. If something an activity needs is missing, you are offered another question or can leave it for later. That never counts against you.</p>
        <dl data-testid="capabilities">
          <Row label="Microphone" value={MIC[c.mic][0]} tone={MIC[c.mic][1]} />
          <Row label="Sound out" value={c.audio_out ? 'Available' : 'Not available'} tone={c.audio_out ? 'ok' : 'warn'} />
          <Row label="MIDI keyboard" value={c.midi === 'ready' && c.midi_inputs.length > 0 ? c.midi_inputs.join(', ') : MIDI[c.midi][0]} tone={MIDI[c.midi][1]}>
            {(c.midi === 'prompt' || c.midi === 'no_devices' || c.midi === 'needs_addon') && (
              <Button
                size="sm"
                className="mt-2"
                data-testid="midi-connect"
                onClick={() => void connectMidi().then((found) => device.update({ capabilities: { midi: found.status, midi_inputs: found.inputs.slice(0, 16) } }))}
              >
                Connect a keyboard
              </Button>
            )}
          </Row>
          <Row label="Speech recognized on this computer" value={localSpeech} />
          <Row label="Voices on this computer" value={voices.isLoading ? 'Looking…' : languages(c.tts.local)} />
          <Row label="Online voices" value={Object.keys(c.tts.remote).length === 0 ? 'None' : `${languages(c.tts.remote)} (${consents.remote_voices ? 'allowed' : 'not used'})`} />
          <Row label="Pronunciation feedback" value={`${tier.name}. Shown as possible issues to listen for, never as a score.`} />
        </dl>
      </Card>

      <Card title="Things that would go online">
        <p className="mb-3 text-sm text-muted">Both are off unless you turn them on, and each applies to this device only. With them off, nothing you say and nothing that is read to you leaves this computer.</p>
        <div className="space-y-4">
          <label className="flex items-start gap-3">
            <input type="checkbox" className="mt-0.5 size-6 shrink-0 accent-(--accent)" checked={consents.cloud_speech} disabled={!c.stt.web_speech_cloud} onChange={(e) => consent('cloud_speech', e.target.checked)} data-testid="consent-cloud-speech" />
            <span>
              <span className="font-semibold">Allow online speech recognition</span>
              <span className="block text-sm text-muted">{c.stt.web_speech_cloud ? CLOUD_SPEECH_LABEL : 'This browser has no speech recognition to turn on.'}</span>
            </span>
          </label>
          <label className="flex items-start gap-3">
            <input type="checkbox" className="mt-0.5 size-6 shrink-0 accent-(--accent)" checked={consents.remote_voices} disabled={Object.keys(c.tts.remote).length === 0} onChange={(e) => consent('remote_voices', e.target.checked)} data-testid="consent-remote-voices" />
            <span>
              <span className="font-semibold">Allow online voices</span>
              <span className="block text-sm text-muted">{Object.keys(c.tts.remote).length === 0 ? 'This device has no online voices to turn on.' : REMOTE_VOICE_LABEL}</span>
            </span>
          </label>
        </div>
      </Card>

      <Card title="Sound check">
        {c.audio_out ? <SoundCheck device={device} /> : <Notice tone="warn">This browser can’t play sound, so there is nothing to measure.</Notice>}
      </Card>
    </div>
  );
}
