// Saving a setting as it is changed, without two saves ever crossing.
//
// A page that saves on every click can send a second save before the first has been answered. If each
// answer were then put back on screen, an old answer could undo a newer choice, and the next click
// would save that old state again. So: one save is on its way at a time; while it is, only the newest
// value asked for is kept, and it goes next; and the page is told whether more is still to come, so it
// can leave what is on screen alone until the last answer is in.

export interface LatestSaver<T> {
  /** Save this value. If a save is on its way, this one waits, and replaces any other that was waiting. */
  save(value: T): void;
  /**
   * The page has gone away. Nothing more is reported and nothing new is accepted, but what was already
   * asked for is still saved: a change the learner made is never dropped because they moved on quickly.
   */
  detach(): void;
  /** True while a save is on its way or waiting. */
  readonly busy: boolean;
}

export function createLatestSaver<T, R>(
  send: (value: T) => Promise<R>,
  on: {
    /** A save was answered. `more`: a newer value is about to be sent, so this answer is already out of date. */
    saved: (result: R, more: boolean) => void;
    /** The newest value could not be saved, and nothing newer is waiting. */
    failed: (value: T) => void;
  },
): LatestSaver<T> {
  let waiting: { value: T } | null = null;
  let busy = false;
  let detached = false;

  const run = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      while (waiting) {
        const { value } = waiting;
        waiting = null;
        try {
          const result = await send(value);
          if (!detached) on.saved(result, waiting !== null);
        } catch {
          // If a newer value is waiting, it goes next and decides what is shown. Otherwise say that this one failed.
          if (!detached && waiting === null) on.failed(value);
        }
      }
    } finally {
      busy = false;
    }
  };

  return {
    save(value) {
      if (detached) return;
      waiting = { value };
      void run();
    },
    detach() {
      detached = true;
    },
    get busy() {
      return busy || waiting !== null;
    },
  };
}
