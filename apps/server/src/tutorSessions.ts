// The open conversations with the tutor. The AI engine keeps each conversation's history in one
// long-lived process, so the server holds on to it between turns and closes it when it goes quiet.
import type { ChatSession, TutorAskDto } from '@pace/core';

/** A conversation idle this long is closed; the next message starts a new one (spec/04 §4.2). */
export const TUTOR_IDLE_MS = 10 * 60_000;

/** A question the tutor's turn ended on is waited for this long. After that its answer is late and is not taken. */
export const ASK_TTL_MS = 5 * 60_000;

/** A gap this long between messages means the learner went away and came back: a new sitting. */
export const SITTING_GAP_MS = 30 * 60_000;

export interface LiveTutor {
  chat: ChatSession;
  lastUsed: number;
  /** When this sitting began, for telling the tutor how long the learner has been at it. */
  sittingStart: number;
  /** True while a reply is being written: one turn at a time. */
  busy: boolean;
  /** How many turns this conversation has had. The first carries the full instructions in the call log. */
  turns: number;
  /** Tool calls the app refused, to tell the model about on its next turn. */
  toolErrors: string[];
  /** True once this conversation has been given an idea, an explanation or an answer key. */
  sawOpen: boolean;
  /**
   * What the model's last turn ended on and is waiting to be told: how sure the learner is, or what
   * a snippet printed. It is answered once, by the step it was asked on, and not after `ASK_TTL_MS`.
   */
  ask: { dto: TutorAskDto; tool: 'confidence_pick' | 'run_check'; stepId: string; at: number } | null;
}

export class TutorSessions {
  private readonly live = new Map<string, LiveTutor>();
  private readonly timer: NodeJS.Timeout;

  constructor(private readonly idleMs = TUTOR_IDLE_MS) {
    this.timer = setInterval(() => this.sweep(Date.now()), 60_000);
    this.timer.unref();
  }

  get(threadId: string): LiveTutor | undefined {
    return this.live.get(threadId);
  }

  open(threadId: string, chat: ChatSession): LiveTutor {
    this.close(threadId);
    const entry: LiveTutor = { chat, lastUsed: Date.now(), sittingStart: Date.now(), busy: false, turns: 0, toolErrors: [], sawOpen: false, ask: null };
    this.live.set(threadId, entry);
    return entry;
  }

  close(threadId: string): void {
    const entry = this.live.get(threadId);
    if (!entry) return;
    this.live.delete(threadId);
    try {
      entry.chat.close();
    } catch {
      /* the process is already gone */
    }
  }

  /** Closes conversations nobody has used for a while. One in the middle of a reply is left alone. */
  sweep(now: number): void {
    for (const [id, entry] of this.live) if (!entry.busy && now - entry.lastUsed > this.idleMs) this.close(id);
  }

  closeAll(): void {
    clearInterval(this.timer);
    for (const id of [...this.live.keys()]) this.close(id);
  }
}
