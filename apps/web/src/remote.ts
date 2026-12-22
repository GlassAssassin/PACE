import { useEffect, useState } from 'react';
import { api, sessionIfKnown } from './api';

/**
 * Whether this window is on a paired device, reached through the owner's remote address (Phase 6,
 * Part 6b). Null until the server has said. Such a window has no code sandbox, and what belongs to
 * the computer (pairing, the AI engine's settings) is refused to it by the server, whatever this says.
 */
export function useIsRemote(): boolean | null {
  // Any page inside the app is drawn after the session is known, so this is usually right from the first draw.
  const [remote, setRemote] = useState<boolean | null>(() => {
    const known = sessionIfKnown();
    return known ? known.remote === true : null;
  });
  useEffect(() => {
    let live = true;
    api
      .session()
      .then((s) => live && setRemote(s.remote === true))
      .catch(() => live && setRemote(false));
    return () => {
      live = false;
    };
  }, []);
  return remote;
}
