// A live picture of a project that is a page with style sheets, drawn in the sandbox (spec/10
// §10.5). The files are handed to the sandbox's runner page, which puts each style sheet the page
// links into the page and draws it in a frame that runs no script and loads nothing from elsewhere.
// Nothing of the page is ever read or drawn on the app's own origin.
import { useEffect, useRef, useState } from 'react';
import type { ToSandbox } from '@pace/core/code';
import { api } from '../api';

export function ProjectPreview({ files, entry }: { files: readonly { name: string; content: string }[]; entry: string }) {
  const [origin, setOrigin] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    void api.session().then((s) => live && setOrigin(s.sandboxOrigin ?? null));
    return () => {
      live = false;
    };
  }, []);
  const key = JSON.stringify({ files, entry });
  useEffect(() => {
    if (!origin || !loaded) return;
    // A short pause, so the picture follows typing without redrawing on every key.
    const timer = setTimeout(() => {
      const message: ToSandbox = { type: 'preview_project', files: files.map((f) => ({ name: f.name, content: f.content.slice(0, 64_000) })), entry };
      frame.current?.contentWindow?.postMessage(message, origin);
    }, 250);
    return () => clearTimeout(timer);
    // `key` stands for the files and the page.
  }, [origin, loaded, key]);
  if (!origin) return null;
  return (
    <div>
      <p className="mb-1.5 text-sm font-semibold">Preview of {entry}</p>
      <iframe
        ref={frame}
        title="Preview of your page"
        src={`${origin}/runner.html`}
        sandbox="allow-scripts allow-same-origin"
        referrerPolicy="no-referrer"
        onLoad={() => setLoaded(true)}
        className="h-56 w-full rounded-2xl border border-line bg-white"
        data-testid="code-preview"
      />
    </div>
  );
}
