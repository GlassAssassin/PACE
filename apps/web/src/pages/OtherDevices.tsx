// Settings → Other devices (Phase 6, Part 6b): PACE on the owner's phone or tablet, through
// Tailscale Serve. Everything here is done at the computer. The page shows the Tailscale command;
// it never runs one. On a paired device the same tab says only which device this is, and lets it leave.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import type { PairedDeviceDto, RemoteAccessDto, TailscaleLookDto } from '@pace/core';
// The rules themselves (no server code comes with them): how a code is shown, and the commands the owner is given.
import { formatCode, httpsPortOf, PAIRING_CODE_TRIES, portsToTakeAway, SERVE_STATUS_COMMAND, serveCommand, serveOffCommand } from '@pace/core/remote';
import { api } from '../api';
import { useIsRemote } from '../remote';
import { Badge, Button, Card, Field, formatTime, Input, Notice } from '../ui';

const KEY = ['remote-access'] as const;

/** A command to copy and run by hand. It can be selected with the keyboard, and copied with the button. */
function Command({ text, label, testid }: { text: string; label: string; testid?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2500);
      })
      .catch(() => setCopied(false));
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code tabIndex={0} aria-label={label} data-testid={testid} className="min-w-0 flex-1 basis-64 select-all break-all rounded-xl bg-sunken px-3 py-2.5 font-mono text-sm text-fg">
        {text}
      </code>
      <Button size="sm" onClick={copy} aria-label={`Copy: ${label}`}>
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

const minutesLeft = (until: number, now: number): string => {
  const m = Math.max(1, Math.ceil((until - now) / 60_000));
  return m === 1 ? 'about a minute' : `about ${m} minutes`;
};

const CODE_END: Record<NonNullable<RemoteAccessDto['lastCodeEnd']>, { tone: 'ok' | 'neutral' | 'warn'; text: string }> = {
  used: { tone: 'ok', text: 'That code was used: the device is paired. It is in the list below.' },
  expired: { tone: 'neutral', text: 'The last code ran out of time before it was used. Show a new one when the device is ready.' },
  withdrawn: { tone: 'neutral', text: 'The last code was cancelled.' },
  cancelled: {
    tone: 'warn',
    text: `The last code was cancelled after ${PAIRING_CODE_TRIES} wrong tries. If that was not you, another device on your Tailscale network tried to pair. It did not get in.`,
  },
};

function Honest() {
  return (
    <ul className="list-disc space-y-2 pl-5" data-testid="remote-honest">
      <li>
        <strong>Who can reach it.</strong> Devices on your Tailscale network can reach a pairing screen and nothing else. Only a device you pair here, with a code shown in this window, gets any further.
      </li>
      <li>
        <strong>What a paired device can open.</strong> Every profile on this copy of PACE. Profiles have no PINs: they keep learning separate, not private. Pair only devices you would hand to anyone who
        uses this copy.
      </li>
      <li>
        <strong>Where things stay.</strong> Lessons, answers, pictures and recordings are still stored on this computer and nowhere else. PACE still listens on this computer only: Tailscale carries the
        connection, encrypted, and nothing is opened to your home network or to the internet.
      </li>
      <li>
        <strong>What stays at the computer.</strong> Pairing and removing devices, the AI engine’s settings, and running code. A code exercise met on a paired device can be left for the computer, and that
        never counts against the learner.
      </li>
      <li>
        <strong>Never use Tailscale Funnel for this.</strong> Funnel puts an address on the public internet. PACE refuses every request that arrives that way.
      </li>
      <li>
        <strong>Publish nothing you don’t trust on this computer’s Tailscale name.</strong> A paired device’s sign-in goes to every HTTPS address on that name, whatever the port.
      </li>
    </ul>
  );
}

/** Step 1: the Tailscale command, shown and never run, with how to check it and how to take it away. */
function Publish({ state, look, onLook, looking, onUse, using }: { state: RemoteAccessDto; look: TailscaleLookDto | undefined; onLook: () => void; looking: boolean; onUse: (address: string) => void; using: boolean }) {
  const found = look?.look ?? null;
  const published = found?.addresses ?? [];
  const inUseElsewhere = found ? found.portsInUse.filter((p) => !published.some((a) => httpsPortOf(a) === p)) : [];
  // Only a port Tailscale shows as PACE's, or the free one suggested above. Never one a saved address names:
  // something else may be published there, and the command would take that away.
  const offPorts = portsToTakeAway(found);
  const checkPort = offPorts[0] ?? null;
  return (
    <Card title="1. Publish PACE on your Tailscale network">
      <div className="space-y-4">
        {state.door === 'failed' ? (
          <Notice tone="danger" title="PACE could not start listening for your devices">
            {state.doorError} Close the other program, then turn this off and on again.
          </Notice>
        ) : state.door === 'open' ? (
          <p>
            PACE is now also listening on this computer’s port <strong>{state.doorPort}</strong>, for Tailscale only. Nothing outside this computer can reach that port by itself.
          </p>
        ) : (
          // Said only when it is true: the port opens a moment after the setting is turned on.
          <Notice tone="warn" title="PACE is not listening for your devices yet">
            Port {state.doorPort} on this computer should open within a moment of turning this on. If this message stays, close PACE and open it again.
          </Notice>
        )}
        <p>
          Tailscale has to be told to forward one secure address to that port. PACE does not change Tailscale’s settings: <strong>you</strong> run the command, in a terminal (PowerShell) on this computer.
        </p>

        {look && !look.ok && <Notice tone="warn" title="PACE could not ask Tailscale what it publishes">{look.problem}</Notice>}

        {published.length > 0 ? (
          <Notice tone="ok" title="Tailscale already forwards an address to PACE">
            <div className="space-y-2">
              {published.map((host) => (
                <div key={host} className="flex flex-wrap items-center gap-2">
                  <code className="break-all font-mono text-sm" data-testid="found-address">{`https://${host}`}</code>
                  {state.host === host ? (
                    <Badge tone="ok">In use</Badge>
                  ) : (
                    <Button size="sm" variant="primary" onClick={() => onUse(`https://${host}`)} disabled={using} data-testid="use-address">
                      Use this address
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </Notice>
        ) : found ? (
          found.freePort !== null ? (
            <div className="space-y-2">
              <p className="font-semibold">Run this once:</p>
              <Command text={serveCommand(found.freePort, state.doorPort)} label="The command that publishes PACE" testid="serve-command" />
              <p className="text-sm text-muted">
                It uses HTTPS port {found.freePort}, which nothing else on this computer is publishing.
                {inUseElsewhere.length > 0 &&
                  ` ${inUseElsewhere.length === 1 ? `Port ${inUseElsewhere[0]} is` : `Ports ${inUseElsewhere.join(' and ')} are`} already used by other things you publish with Tailscale. This command does not touch them.`}
              </p>
            </div>
          ) : (
            <Notice tone="warn" title="No free port">
              Tailscale Serve already uses all three of its HTTPS ports (443, 8443 and 10000) on this computer for other things. PACE will not suggest replacing one of them. Free one yourself if you want
              to use PACE on another device.
            </Notice>
          )
        ) : (
          <div className="space-y-2">
            <p className="font-semibold">First see which ports Tailscale already uses:</p>
            <Command text={SERVE_STATUS_COMMAND} label="The command that lists what Tailscale publishes" />
            <p>
              Then pick one of 443, 8443 or 10000 that is <strong>not</strong> listed, and run this with it in place of PORT. Using a port that is listed would replace what you publish there.
            </p>
            <Command text={`tailscale serve --bg --https=PORT http://127.0.0.1:${state.doorPort}`} label="The command that publishes PACE, with PORT to fill in" testid="serve-command" />
          </div>
        )}

        {found?.publishesLocalPort && (
          <Notice tone="danger" title="Something publishes PACE’s own local port">
            Tailscale is forwarding something to a port PACE keeps for this computer alone. Remove that entry (see <code className="font-mono text-sm">{SERVE_STATUS_COMMAND}</code>) and use the
            command above instead. PACE refuses a web address that is forwarded there. It cannot refuse a plain TCP forward: that looks exactly like this computer, so any device on your Tailscale
            network could use PACE through it with no pairing at all.
          </Notice>
        )}
        {found && found.funnelled.length > 0 && (
          <Notice tone="danger" title="This address is open to the public internet">
            Tailscale Funnel is on for the address that forwards to PACE. PACE refuses every request that arrives that way, but turn Funnel off for it: PACE is for your own devices only.
          </Notice>
        )}

        <div className="space-y-2 text-[15px]">
          <p>
            <strong>To check it worked:</strong> run <code className="font-mono text-sm">{SERVE_STATUS_COMMAND}</code>. It should list an address that starts with https:// and ends in .ts.net
            {checkPort && checkPort !== 443 ? `:${checkPort}` : ''}, with <code className="font-mono text-sm">http://127.0.0.1:{state.doorPort}</code> under it. Then press “Look again”.
          </p>
          <div className="space-y-1.5">
            <p>
              <strong>To take it away again:</strong>
            </p>
            {offPorts.length > 0 ? (
              offPorts.map((port) => <Command key={port} text={serveOffCommand(port)} label="The command that stops publishing PACE" testid="serve-off-command" />)
            ) : (
              <>
                <Command text="tailscale serve --https=PORT off" label="The command that stops publishing PACE, with PORT to fill in" testid="serve-off-command" />
                <p className="text-sm text-muted">
                  Put the port you published PACE on in place of PORT. Check it with <code className="font-mono text-sm">{SERVE_STATUS_COMMAND}</code> first: this command takes away whatever is published
                  on the port it names.
                </p>
              </>
            )}
          </div>
        </div>
        <Button onClick={onLook} disabled={looking} data-testid="look-tailscale">
          {looking ? 'Looking…' : look ? 'Look again' : 'Ask Tailscale'}
        </Button>
        <p className="text-sm text-muted">Looking only reads what Tailscale publishes. It changes nothing.</p>
      </div>
    </Card>
  );
}

/** Step 2: the one address PACE answers at. */
function Address({ state, onSave, saving, error }: { state: RemoteAccessDto; onSave: (address: string | null) => void; saving: boolean; error: string | null }) {
  const [draft, setDraft] = useState(state.address ?? '');
  useEffect(() => setDraft(state.address ?? ''), [state.address]);
  return (
    <Card title="2. The address">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          onSave(draft.trim() || null);
        }}
      >
        <Field label="Address for your devices" hint="PACE answers a device at this one address and at no other. “Use this address” in step 1 fills it in; you can also type it.">
          <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="https://computer.example.ts.net:10000" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} data-testid="remote-address" />
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant={state.address ? 'secondary' : 'primary'} disabled={saving || draft.trim() === (state.address ?? '')} data-testid="save-address">
            Save the address
          </Button>
          {state.address && <Badge tone="ok">Set</Badge>}
        </div>
        {error && <Notice tone="danger">{error}</Notice>}
        {state.address && state.devices.length > 0 && <p className="text-sm text-muted">If the name in the address changes, devices paired at the old one will need pairing again.</p>}
      </form>
    </Card>
  );
}

/** Step 3: a code, shown here and only here, for one named device. */
function Pair({ state, onShow, onCancel, busy, error }: { state: RemoteAccessDto; onShow: (name: string) => void; onCancel: () => void; busy: boolean; error: string | null }) {
  const [name, setName] = useState('');
  const paused = state.pausedUntil !== null;
  if (!state.address) {
    return (
      <Card title="3. Pair a device">
        <p className="text-muted">Set the address in step 2 first.</p>
      </Card>
    );
  }
  return (
    <Card title="3. Pair a device">
      <div className="space-y-4">
        {state.pairing ? (
          <div className="space-y-3" data-testid="pairing-live">
            <p>
              On <strong>{state.pairing.name}</strong>, with Tailscale turned on, open this address in the browser and type the code:
            </p>
            <code className="block break-all rounded-xl bg-sunken px-3 py-2.5 font-mono text-sm" data-testid="pair-address">
              {state.address}
            </code>
            <p className="font-display text-5xl font-bold tracking-wider tabular-nums" aria-label={`Pairing code ${state.pairing.code.split('').join(' ')}`} data-testid="pairing-code">
              {formatCode(state.pairing.code)}
            </p>
            <p className="text-sm text-muted" role="status">
              Good for {minutesLeft(state.pairing.expiresAt, state.now)} more, and for one device. {state.pairing.triesLeft < PAIRING_CODE_TRIES && `${state.pairing.triesLeft} wrong ${state.pairing.triesLeft === 1 ? 'try' : 'tries'} left. `}
              Show it to nobody you would not hand this copy of PACE to.
            </p>
            <Button onClick={onCancel} disabled={busy} data-testid="cancel-code">
              Cancel this code
            </Button>
          </div>
        ) : (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) onShow(name.trim());
            }}
          >
            {paused && (
              <Notice tone="warn" title="Pairing is paused">
                There were too many wrong codes. No device can be paired for {minutesLeft(state.pausedUntil!, state.now)}. If that was not you, another device on your Tailscale network was trying codes. It
                did not get in.
              </Notice>
            )}
            {!paused && state.lastCodeEnd && <Notice tone={CODE_END[state.lastCodeEnd].tone}>{CODE_END[state.lastCodeEnd].text}</Notice>}
            <Field label="A name for the device" hint="For your own list, so you can tell your devices apart and remove one later.">
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="My phone" data-testid="device-name" />
            </Field>
            <Button type="submit" variant="primary" disabled={busy || paused || !name.trim()} data-testid="show-code">
              Show a pairing code
            </Button>
            <p className="text-sm text-muted">The code appears in this window only. It lasts five minutes, works once, and is cancelled after {PAIRING_CODE_TRIES} wrong tries.</p>
          </form>
        )}
        {error && <Notice tone="danger">{error}</Notice>}
      </div>
    </Card>
  );
}

function DeviceRow({ device, onRename, onRemove, busy }: { device: PairedDeviceDto; onRename: (name: string) => void; onRemove: () => void; busy: boolean }) {
  const [mode, setMode] = useState<'show' | 'rename' | 'remove'>('show');
  const [name, setName] = useState(device.name);
  return (
    <li className="space-y-2 rounded-2xl bg-sunken p-4" data-testid="paired-device">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="break-words font-semibold" data-testid="paired-device-name">
            {device.name}
          </p>
          <p className="text-sm text-muted">
            Paired {formatTime(device.pairedAt)}. {device.lastSeenAt ? `Last seen ${formatTime(device.lastSeenAt)}.` : 'Not seen since.'}
          </p>
        </div>
        {mode === 'show' && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setMode('rename')} aria-label={`Rename ${device.name}`}>
              Rename
            </Button>
            <Button size="sm" variant="danger" onClick={() => setMode('remove')} aria-label={`Remove ${device.name}`} data-testid="remove-device">
              Remove…
            </Button>
          </div>
        )}
      </div>
      {mode === 'rename' && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            onRename(name.trim());
            setMode('show');
          }}
        >
          <div className="min-w-0 flex-1 basis-48">
            <Field label="New name">
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoFocus />
            </Field>
          </div>
          <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
            Save
          </Button>
          <Button type="button" onClick={() => setMode('show')}>
            Cancel
          </Button>
        </form>
      )}
      {mode === 'remove' && (
        <div className="space-y-2">
          <p>Removing it takes effect at once: the device is cut off in the middle of whatever it is doing, and needs a new code to come back.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="danger" onClick={onRemove} disabled={busy} data-testid="confirm-remove-device">
              Yes, remove {device.name}
            </Button>
            <Button onClick={() => setMode('show')}>Keep it</Button>
          </div>
        </div>
      )}
    </li>
  );
}

/** At the computer: the whole of it. */
function AtComputer() {
  const qc = useQueryClient();
  const remote = useQuery({
    queryKey: KEY,
    queryFn: api.remoteAccess,
    // While a code is waiting, look often: the page should say so the moment the device is paired. The same while the
    // port for other devices is still opening.
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data?.enabled) return false;
      return data.door !== 'open' ? 1000 : data.pairing ? 2000 : 20_000;
    },
  });
  const look = useQuery({ queryKey: ['remote-tailscale'], queryFn: api.lookAtTailscale, enabled: remote.data?.enabled === true, staleTime: Infinity, retry: false });
  const put = (data: RemoteAccessDto) => qc.setQueryData(KEY, data);
  const toggle = useMutation({ mutationFn: (enabled: boolean) => api.setRemoteAccess({ enabled }), onSuccess: put });
  const address = useMutation({ mutationFn: (value: string | null) => api.setRemoteAccess({ address: value }), onSuccess: put });
  const show = useMutation({ mutationFn: (name: string) => api.newPairingCode(name), onSuccess: put });
  const cancel = useMutation({ mutationFn: api.cancelPairingCode, onSuccess: put });
  const rename = useMutation({ mutationFn: (v: { id: string; name: string }) => api.renamePairedDevice(v.id, v.name), onSuccess: put });
  const remove = useMutation({ mutationFn: (id: string) => api.removePairedDevice(id), onSuccess: put });
  const [confirmOff, setConfirmOff] = useState(false);

  if (remote.isError) return <Notice tone="danger">{(remote.error as Error).message}</Notice>;
  if (!remote.data) return <p className="text-muted">Loading…</p>;
  const state = remote.data;

  return (
    <div className="space-y-5" data-testid="other-devices">
      <Card title="Use PACE on my other devices" action={<Badge tone={state.enabled ? 'ok' : 'neutral'}>{state.enabled ? 'On' : 'Off'}</Badge>}>
        <div className="space-y-4">
          <p>
            You can open this copy of PACE on your phone or tablet through <strong>Tailscale</strong>, a private network between your own devices. It is off unless you turn it on here, and while it is
            off nothing about PACE is different.
          </p>
          <Honest />
          {state.enabled ? (
            confirmOff ? (
              <div className="space-y-2">
                <p>Turning it off closes the door at once. Paired devices are cut off, and stay in the list for when you turn it on again.</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="danger"
                    onClick={() => {
                      toggle.mutate(false);
                      setConfirmOff(false);
                    }}
                    disabled={toggle.isPending}
                    data-testid="confirm-remote-off"
                  >
                    Yes, turn it off
                  </Button>
                  <Button onClick={() => setConfirmOff(false)}>Leave it on</Button>
                </div>
              </div>
            ) : (
              <Button onClick={() => setConfirmOff(true)} data-testid="remote-off">
                Turn this off…
              </Button>
            )
          ) : (
            <Button variant="primary" onClick={() => toggle.mutate(true)} disabled={toggle.isPending} data-testid="remote-on">
              Turn this on
            </Button>
          )}
          {toggle.isError && <Notice tone="danger">{(toggle.error as Error).message}</Notice>}
          {!state.enabled && state.devices.length > 0 && (
            <p className="text-sm text-muted">
              {state.devices.length === 1 ? 'One device is' : `${state.devices.length} devices are`} still paired from before. While this is off they cannot reach PACE.
            </p>
          )}
        </div>
      </Card>

      {state.enabled && (
        <>
          <Publish state={state} look={look.data} onLook={() => void look.refetch()} looking={look.isFetching} onUse={(value) => address.mutate(value)} using={address.isPending} />
          <Address state={state} onSave={(value) => address.mutate(value)} saving={address.isPending} error={address.isError ? (address.error as Error).message : null} />
          <Pair
            state={state}
            onShow={(name) => show.mutate(name)}
            onCancel={() => cancel.mutate()}
            busy={show.isPending || cancel.isPending}
            error={show.isError ? (show.error as Error).message : null}
          />
        </>
      )}

      {(state.enabled || state.devices.length > 0) && (
        <Card title="Paired devices">
          {state.devices.length === 0 ? (
            <p className="text-muted" data-testid="no-devices">
              No device is paired.
            </p>
          ) : (
            <ul className="space-y-3">
              {state.devices.map((d) => (
                <DeviceRow key={d.id} device={d} busy={rename.isPending || remove.isPending} onRename={(name) => rename.mutate({ id: d.id, name })} onRemove={() => remove.mutate(d.id)} />
              ))}
            </ul>
          )}
          {(rename.isError || remove.isError) && <Notice tone="danger">{((rename.error ?? remove.error) as Error).message}</Notice>}
        </Card>
      )}
    </div>
  );
}

/** On a paired device: which device this is, and a way to leave. Nothing about any other device. */
function OnDevice() {
  const self = useQuery({ queryKey: ['remote-self'], queryFn: api.remoteSelf });
  const [confirming, setConfirming] = useState(false);
  const forget = useMutation({
    mutationFn: api.forgetThisDevice,
    // The server has taken this device's pairing away. Loading the page again brings the pairing screen.
    onSuccess: () => window.location.replace('/'),
  });
  return (
    <div className="space-y-5" data-testid="this-device">
      <Card title="This device">
        <div className="space-y-4">
          <p>
            You are using PACE on <strong data-testid="this-device-name">{self.data?.deviceName ?? 'a paired device'}</strong>, through your Tailscale network. PACE itself runs on your computer, and
            everything you do here is stored there.
          </p>
          <Honest />
          <p className="text-muted">Devices are paired and removed at the computer: Settings, then Other devices.</p>
          {confirming ? (
            <div className="space-y-2">
              <p>This device will need a new pairing code from the computer before it can open PACE again. Nothing on the computer is deleted.</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="danger" onClick={() => forget.mutate()} disabled={forget.isPending} data-testid="confirm-forget-device">
                  Yes, stop using PACE here
                </Button>
                <Button onClick={() => setConfirming(false)}>Stay paired</Button>
              </div>
            </div>
          ) : (
            <Button onClick={() => setConfirming(true)} data-testid="forget-device">
              Stop using PACE on this device…
            </Button>
          )}
          {forget.isError && <Notice tone="danger">{(forget.error as Error).message}</Notice>}
        </div>
      </Card>
    </div>
  );
}

export function OtherDevicesTab(): ReactNode {
  const remote = useIsRemote();
  if (remote === null) return <p className="text-muted">Loading…</p>;
  return remote ? <OnDevice /> : <AtComputer />;
}
