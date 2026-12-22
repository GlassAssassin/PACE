// Stands in for an engine until the owner chooses one. PACE never picks for them, so nothing is run,
// looked for or sent before that: every call ends here, and says where to choose.
import { AdapterError, type ChatSession, type ProviderAdapter, type ProviderStatus, type StructuredResult } from '@pace/core';

export const NOT_CHOSEN = 'No AI engine is chosen yet. Choose one in Settings, under AI engine.';

export class NotChosenAdapter implements ProviderAdapter {
  readonly id = 'none' as const;

  async status(): Promise<ProviderStatus> {
    return { ready: false, state: 'not_chosen', detail: NOT_CHOSEN };
  }

  async runStructured(): Promise<StructuredResult> {
    throw new AdapterError('not_installed', NOT_CHOSEN);
  }

  openChat(): ChatSession {
    return {
      async *send() {
        yield { type: 'error', error: new AdapterError('not_installed', NOT_CHOSEN) };
      },
      close: () => undefined,
    };
  }
}
