// The shell's side of the reminder: ask the server every few seconds, show what it hands back.
//
// The server decides everything (`apps/server/src/desktop.ts`, and the rule in packages/core). The
// shell only says whether its window is in front, and learns two things: whether to keep running when
// the window closes, and whether to show a reminder now. Nothing about what anyone is learning passes
// through here, and what comes back is checked before it is shown.

export interface ShellNotice {
  kind: 'reminder' | 'sample';
  title: string;
  body: string;
}

export interface PollReply {
  keepRunning: boolean;
  notify: ShellNotice | null;
}

/** How often the shell asks. */
export const POLL_MS = 20_000;

const clean = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  // One line of ordinary text: line breaks and other control characters become a space, and the length is capped.
  const text = [...value].map((ch) => (ch < ' ' || ch === '\u007f' ? ' ' : ch)).join('').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : null;
};

/** Reads the server's answer. Anything that is not the expected shape reads as "nothing to do". */
export function readPollReply(json: unknown): PollReply {
  const nothing: PollReply = { keepRunning: false, notify: null };
  if (!json || typeof json !== 'object') return nothing;
  const raw = json as { keepRunning?: unknown; notify?: unknown };
  const reply: PollReply = { keepRunning: raw.keepRunning === true, notify: null };
  if (raw.notify && typeof raw.notify === 'object') {
    const n = raw.notify as { kind?: unknown; title?: unknown; body?: unknown };
    const title = clean(n.title, 60);
    const body = clean(n.body, 200);
    if ((n.kind === 'reminder' || n.kind === 'sample') && title && body) reply.notify = { kind: n.kind, title, body };
  }
  return reply;
}

export interface PollDeps {
  /** The app's own address, `http://127.0.0.1:<port>`. */
  origin: string;
  /** The key this shell made and handed to the server it started. */
  key: string;
  fetcher?: typeof fetch;
  windowFront: () => boolean;
  /** This run's launch secret, read from the data folder; the server gives its session token only to one who shows it. */
  launchKey?: () => string | null;
}

export type PollOutcome =
  | { status: 'ok'; reply: PollReply }
  /** The server is not one this shell started (or is older than this shell): it has no reminders for us. */
  | { status: 'not_ours' }
  /** Nothing answered, or not in a way that could be read. Try again at the next turn. */
  | { status: 'unavailable' };

/**
 * One question to the server. It fetches the session token the same way the page does (the server
 * makes a new one each time it starts), and asks again once if the token turned out to be stale.
 */
export class ReminderPoller {
  private token: string | null = null;

  constructor(private readonly deps: PollDeps) {}

  private get fetch(): typeof fetch {
    return this.deps.fetcher ?? fetch;
  }

  private async readToken(): Promise<string | null> {
    try {
      const launch = this.deps.launchKey?.() ?? null;
      const res = await this.fetch(`${this.deps.origin}/api/session`, { signal: AbortSignal.timeout(3000), ...(launch ? { headers: { 'x-pace-launch': launch } } : {}) });
      if (!res.ok) return null;
      const token = ((await res.json()) as { token?: unknown }).token;
      return typeof token === 'string' && token ? token : null;
    } catch {
      return null;
    }
  }

  async poll(): Promise<PollOutcome> {
    for (let attempt = 0; attempt < 2; attempt++) {
      this.token ??= await this.readToken();
      if (!this.token) return { status: 'unavailable' };
      let res: Response;
      try {
        res = await this.fetch(`${this.deps.origin}/api/desktop/poll`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-pace-token': this.token, 'x-pace-desktop': this.deps.key },
          body: JSON.stringify({ windowFront: this.deps.windowFront() }),
          signal: AbortSignal.timeout(5000),
        });
      } catch {
        return { status: 'unavailable' };
      }
      if (res.status === 401) {
        // The server was restarted and has a new token. Fetch it and ask once more.
        this.token = null;
        continue;
      }
      if (res.status === 404) return { status: 'not_ours' };
      if (!res.ok) return { status: 'unavailable' };
      try {
        return { status: 'ok', reply: readPollReply(await res.json()) };
      } catch {
        return { status: 'unavailable' };
      }
    }
    return { status: 'unavailable' };
  }
}

export interface LoopDeps {
  poller: Pick<ReminderPoller, 'poll'>;
  /** Shows a reminder. */
  notify: (notice: ShellNotice) => void;
  /** Told whenever the "keep running" setting is read. */
  onKeepRunning: (keepRunning: boolean) => void;
  /** Is the window in front right now? Asked again at the moment a reminder is about to be shown. */
  inFront?: () => boolean;
  everyMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Asks on a timer, one question at a time (a slow answer never overlaps the next question), and stops
 * for good when told to or when the server turns out not to be this shell's.
 */
export class ReminderLoop {
  private handle: unknown = null;
  private running = false;
  private busy: Promise<PollReply | null> | null = null;
  /** The last "keep running" the server gave. Off until it has said otherwise. */
  keepRunning = false;

  constructor(private readonly deps: LoopDeps) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.turn();
  }

  stop(): void {
    this.running = false;
    if (this.handle !== null) (this.deps.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout)))(this.handle);
    this.handle = null;
  }

  /** Asks now. Used when the window is being closed, so the freshest setting decides what closing does. */
  async now(): Promise<PollReply | null> {
    if (this.busy) return this.busy;
    this.busy = (async () => {
      const outcome = await this.deps.poller.poll();
      if (outcome.status === 'not_ours') {
        this.stop();
        this.keepRunning = false;
        this.deps.onKeepRunning(false);
        return null;
      }
      if (outcome.status !== 'ok') return null;
      this.keepRunning = outcome.reply.keepRunning;
      this.deps.onKeepRunning(this.keepRunning);
      const notice = outcome.reply.notify;
      // The server decided with what it was told when the question was sent. If the learner has opened the
      // window since, a reminder would land in the middle of what they are doing: it is not shown. (The day
      // stays settled; they are in the app, which is all a reminder is for.) A sample was asked for from
      // the window, so it is shown wherever the window is.
      if (notice && !(notice.kind === 'reminder' && this.deps.inFront?.())) this.deps.notify(notice);
      return outcome.reply;
    })();
    try {
      return await this.busy;
    } finally {
      this.busy = null;
    }
  }

  private async turn(): Promise<void> {
    await this.now();
    if (!this.running) return;
    this.handle = (this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms)))(() => void this.turn(), this.deps.everyMs ?? POLL_MS);
  }
}
