// Settings → Reminders (Phase 6, Part 6a). One quiet reminder a day when reviews are due, shown by the
// installed app. Off unless turned on here. In a browser the page says what reminders need and offers
// no switch: nothing here pretends to work where it cannot.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DesktopSettingsDto, ProfileDto } from '@pace/core';
import { api } from '../api';
import { Button, Card, Field, Notice, Select } from '../ui';
import { createLatestSaver, type LatestSaver } from './latestSaver';

const two = (n: number) => String(n).padStart(2, '0');
/** Every quarter of an hour, as "HH:MM". A stored time that is not on a quarter is offered too, in its place. */
function timesOfDay(current: string): string[] {
  const times = Array.from({ length: 96 }, (_, i) => `${two(Math.floor(i / 4))}:${two((i % 4) * 15)}`);
  return times.includes(current) ? times : [...times, current].sort();
}
/** A time of day as this computer writes one ("6:00 PM" or "18:00"). */
function timeLabel(time: string): string {
  const [hour, minute] = time.split(':').map(Number);
  return new Date(2000, 0, 1, hour, minute).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

type Choices = Pick<DesktopSettingsDto, 'reminder' | 'keepRunning'>;
const choicesOf = (data: DesktopSettingsDto): Choices => ({ reminder: data.reminder, keepRunning: data.keepRunning });

export function RemindersTab({ profile }: { profile: ProfileDto }) {
  const qc = useQueryClient();
  // The answer belongs to one profile, so it is kept under that profile's name.
  const key = useMemo(() => ['desktop-settings', profile.id], [profile.id]);
  const settings = useQuery({ queryKey: key, queryFn: api.desktopSettings });
  const [draft, setDraft] = useState<Choices | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [sampled, setSampled] = useState(false);
  // Each change is saved at once, one save at a time. An answer that a newer change has already overtaken
  // is kept as "what is stored" but is not put back on screen (`latestSaver.ts` says why).
  const saver = useRef<LatestSaver<Choices> | null>(null);
  useEffect(() => {
    // Made when the page is put on screen, and bound to the profile that is open then: a change that waits
    // its turn is still saved as this profile.
    const made = createLatestSaver<Choices, DesktopSettingsDto>(api.desktopSettingsSaver(), {
      saved: (data) => {
        setSaveFailed(false);
        qc.setQueryData(key, data);
      },
      failed: () => {
        setSaveFailed(true);
        // What could not be stored is shown as it was.
        const stored = qc.getQueryData<DesktopSettingsDto>(key);
        if (stored) setDraft(choicesOf(stored));
      },
    });
    saver.current = made;
    // Leaving the page reports nothing more, but a change that was still waiting is saved all the same.
    return () => {
      made.detach();
      if (saver.current === made) saver.current = null;
    };
  }, [qc, key]);
  // What is on screen follows what is stored, except while a change of the learner's own is still being saved.
  useEffect(() => {
    if (settings.data && !saver.current?.busy) setDraft(choicesOf(settings.data));
  }, [settings.data]);
  const sample = useMutation({ mutationFn: api.sampleReminder, onSuccess: () => setSampled(true) });

  if (settings.isError) return <Notice tone="danger">The reminder settings could not be read. Close and open the app, then look again.</Notice>;
  if (!settings.data || !draft) return <p className="text-muted">Loading…</p>;

  if (!settings.data.installed) {
    return (
      <div className="space-y-5" data-testid="reminders-tab">
        <Card title="A daily reminder">
          <Notice tone="neutral" title="Reminders need the installed PACE app">
            <p data-testid="reminders-not-installed">
              You are using PACE in a browser window, which stops when you close it, so it cannot show you a reminder. The installed app can: it has a setting here for one reminder a day, at a time you choose, when you have reviews due.
            </p>
          </Notice>
        </Card>
      </div>
    );
  }

  const change = (next: Choices) => {
    setDraft(next);
    setSampled(false);
    saver.current?.save(next);
  };
  const { reminder, keepRunning } = draft;

  return (
    <div className="space-y-5" data-testid="reminders-tab">
      <Card title="A daily reminder">
        <div className="space-y-5">
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              className="mt-0.5 size-6 shrink-0 accent-(--accent)"
              checked={reminder.enabled}
              onChange={(e) => change({ reminder: { ...reminder, enabled: e.target.checked }, keepRunning })}
              data-testid="reminder-enabled"
            />
            <span>
              <span className="font-semibold">Remind {profile.displayName} when reviews are due</span>
              <span className="block text-sm text-muted">
                At most one reminder a day, and only on a day when reviews are due. It says “Your reviews are ready when you are.” and nothing else. Clicking it opens PACE on Today.
              </span>
            </span>
          </label>
          <div className="max-w-xs">
            <Field label="Time of day" hint="By this profile’s own clock. If you are in the middle of something in PACE, the reminder waits until you have been out of the app for ten minutes.">
              <Select value={reminder.time} disabled={!reminder.enabled} onChange={(e) => change({ reminder: { ...reminder, time: e.target.value }, keepRunning })} data-testid="reminder-time">
                {timesOfDay(reminder.time).map((time) => (
                  <option key={time} value={time}>
                    {timeLabel(time)}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" onClick={() => sample.mutate()} disabled={sample.isPending} data-testid="reminder-sample">
              Show a sample now
            </Button>
            <p className="text-sm text-muted" role="status" data-testid="reminder-sample-line">
              {sampled
                ? 'A sample appears within half a minute. If none does, Windows is not letting PACE show notifications: look in Windows Settings, under System, then Notifications.'
                : 'See what a reminder looks like, and check that Windows lets PACE show one.'}
            </p>
          </div>
        </div>
      </Card>

      <Card title="When the window is closed">
        <div className="space-y-4">
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              className="mt-0.5 size-6 shrink-0 accent-(--accent)"
              checked={keepRunning}
              onChange={(e) => change({ reminder, keepRunning: e.target.checked })}
              data-testid="keep-running"
            />
            <span>
              <span className="font-semibold">Keep PACE running in the background</span>
              <span className="block text-sm text-muted">
                Closing the window then leaves a small PACE icon beside the clock. Click it to open PACE again, or right-click it to quit. This is one setting for the whole app, whoever is using it.
              </span>
            </span>
          </label>
          <Notice tone="neutral">
            <p data-testid="reminder-limits">
              {keepRunning
                ? 'A reminder can come whenever PACE is running, with its window open or closed. PACE does not start with Windows: open it once after you sign in.'
                : 'With this off, closing the window closes PACE, so a reminder can only come while PACE is open. PACE does not start with Windows either.'}
            </p>
          </Notice>
        </div>
      </Card>

      {saveFailed && <Notice tone="danger">That change could not be saved. Try it again.</Notice>}
      {sample.isError && <Notice tone="danger">The sample could not be asked for. Try it again.</Notice>}
    </div>
  );
}
