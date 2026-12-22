// Automatic backups, on Settings → Data (Phase 6). The server writes them; this card sets where,
// how often and how many, and shows how the last one went.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { BackupEvery, BackupStatusDto } from '@pace/core';
import { api } from '../api';
import { Button, Card, Field, formatTime, Input, Notice, Select } from '../ui';

export function BackupsCard() {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ['backups'], queryFn: api.backups });
  const [enabled, setEnabled] = useState(false);
  const [folder, setFolder] = useState('');
  const [every, setEvery] = useState<BackupEvery>('day');
  const [keep, setKeep] = useState('7');
  const [loaded, setLoaded] = useState(false);
  // The form starts from what is saved, once, and is the person's own from then on.
  useEffect(() => {
    if (!status.data || loaded) return;
    setEnabled(status.data.settings.enabled);
    setFolder(status.data.settings.folder);
    setEvery(status.data.settings.every);
    setKeep(String(status.data.settings.keep));
    setLoaded(true);
  }, [status.data, loaded]);
  const store = (data: BackupStatusDto) => {
    qc.setQueryData(['backups'], data);
    setFolder(data.settings.folder);
  };
  const save = useMutation({ mutationFn: () => api.saveBackups({ enabled, folder, every, keep: Math.round(Number(keep)) || 7 }), onSuccess: store });
  const run = useMutation({ mutationFn: api.runBackup, onSuccess: store });
  const s = status.data;
  const keepNumber = Number(keep);
  const keepOk = Number.isInteger(keepNumber) && keepNumber >= 1 && keepNumber <= 60;

  return (
    <Card title="Automatic backups">
      <div className="min-w-0 space-y-4 break-words" data-testid="backups">
        <p>
          Everything you have done here lives in one folder on this computer. With backups on, PACE also writes a copy of every profile to a folder you name: when the app is opened and one is due, and again while it stays
          open. It makes no AI call, and you can keep using the app while it runs.
        </p>
        <Notice tone="warn" title="A backup can be read by anyone who can open it">
          It is a full export of a profile: every answer, note and conversation, in plain readable form, not encrypted. The folder is yours to protect. A folder that syncs to a cloud service sends the backups wherever it
          syncs.
        </Notice>
        {status.isError && <Notice tone="danger">{status.error.message}</Notice>}
        <label className="flex min-h-11 items-center gap-3 font-semibold">
          <input type="checkbox" className="size-6 shrink-0" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={!s} data-testid="backups-enabled" />
          Back up every profile automatically
        </label>
        <Field label="Folder for the backups" hint="Type or paste the full path of a folder that already exists on this computer, such as D:\Backups\PACE. A browser page cannot open a folder picker. It must not be inside the app’s own data folder or program folder.">
          <Input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="D:\Backups\PACE" spellCheck={false} autoComplete="off" disabled={!s} data-testid="backups-folder" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="How often">
            <Select value={every} onChange={(e) => setEvery(e.target.value === 'week' ? 'week' : 'day')} disabled={!s} data-testid="backups-every">
              <option value="day">Each day the app is opened</option>
              <option value="week">Once a week</option>
            </Select>
          </Field>
          <Field label="Backups to keep for each profile" hint="From 1 to 60. Older ones are removed.">
            <Input type="number" min={1} max={60} step={1} value={keep} onChange={(e) => setKeep(e.target.value)} disabled={!s} data-testid="backups-keep" />
          </Field>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => save.mutate()} disabled={!s || save.isPending || !keepOk} data-testid="backups-save">
            {save.isPending ? 'Checking the folder…' : 'Save backup settings'}
          </Button>
          <Button onClick={() => run.mutate()} disabled={!s?.settings.enabled || run.isPending || save.isPending} data-testid="backups-run">
            {run.isPending ? 'Writing a backup…' : 'Back up now'}
          </Button>
        </div>
        {!keepOk && <Notice tone="danger">Keep between 1 and 60 backups.</Notice>}
        {save.isError && (
          <div data-testid="backups-save-error">
            <Notice tone="danger">{save.error.message}</Notice>
          </div>
        )}
        {run.isError && <Notice tone="danger">{run.error.message}</Notice>}
        {save.isSuccess && !save.isPending && <Notice tone="ok">{s?.settings.enabled ? 'Saved. The folder was checked: PACE can write in it.' : 'Saved. Backups are off.'}</Notice>}
        {s && (
          <div className="space-y-2" data-testid="backups-status">
            {s.lastFailure && (
              <div data-testid="backups-failure">
                <Notice tone="danger" title={`The last try, on ${formatTime(s.lastFailure.at)}, did not work`}>
                  {s.lastFailure.message}
                </Notice>
              </div>
            )}
            <p data-testid="backups-last">
              {s.lastSuccess
                ? `Last backup: ${formatTime(s.lastSuccess.at)}, ${s.lastSuccess.files} ${s.lastSuccess.files === 1 ? 'file' : 'files'} (one for each profile), in ${s.lastSuccess.folder}`
                : s.settings.enabled
                  ? 'No backup has been written yet.'
                  : 'Backups are off. Nothing is written until you turn them on and name a folder.'}
            </p>
            {s.settings.enabled && s.nextDueAt !== null && <p className="text-sm text-muted">{s.nextDueAt <= Date.now() ? 'The next one is written the next time the app looks, within a few minutes.' : `The next one is due ${formatTime(s.nextDueAt)}, if the app is open then; otherwise when it is next opened.`}</p>}
          </div>
        )}
        <div className="space-y-2 text-sm text-muted">
          <p>
            <strong className="font-semibold text-fg">To restore</strong>, use “Import a profile from a file” above with a backup file. A profile that is still here must be deleted first. A backup can be read back
            by the version of PACE that wrote it and by any later one, never by an earlier one.
          </p>
          <p>
            Only backups this copy of PACE wrote are ever removed from the folder, and only the oldest beyond the number you keep. Nothing else in the folder is touched. A backup that fails removes nothing. Deleting a
            profile does not delete its backups.
          </p>
        </div>
      </div>
    </Card>
  );
}
