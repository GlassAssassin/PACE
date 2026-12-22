// Safe renderers for model-written content (spec/12 §12.4). Every model-written string is untrusted:
// no raw HTML, no scripts, no remote resources, links only from the allowlist.
import DOMPurify from 'dompurify';
import 'katex/dist/katex.min.css';
import { useEffect, useId, useState } from 'react';
import Markdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { allowedLink } from './links';

const MAX_MERMAID_CHARS = 6000;

const schema = {
  ...defaultSchema,
  tagNames: (defaultSchema.tagNames ?? []).filter((t) => t !== 'img' && t !== 'input'),
  attributes: {
    ...defaultSchema.attributes,
    code: [...(defaultSchema.attributes?.code ?? []), ['className', /^language-./, 'math-inline', 'math-display']],
  },
  protocols: { ...defaultSchema.protocols, href: ['https'], src: [] },
} as typeof defaultSchema;

/** Markdown with math. Raw HTML is never rendered, images are dropped, and links must be on the allowlist. */
export function SafeMarkdown({ source }: { source: string }) {
  return (
    <div className="prose-pace">
      <Markdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeSanitize, schema], [rehypeKatex, { trust: false, strict: 'warn', maxExpand: 200, throwOnError: false }]]}
        components={{
          a: ({ href, children }) => {
            const safe = allowedLink(href);
            return safe ? (
              <a href={safe} target="_blank" rel="noreferrer noopener">
                {children}
              </a>
            ) : (
              <span data-blocked-link="">{children}</span>
            );
          },
          img: () => null,
        }}
      >
        {source}
      </Markdown>
    </div>
  );
}

function sanitizeSvg(svg: string): string {
  return DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ['script', 'foreignObject', 'a', 'image', 'use', 'style'],
    FORBID_ATTR: ['href', 'xlink:href'],
  });
}

/** Model-written SVG, sanitized and shown as an image, where scripts can never run. */
export function SafeSvg({ source, alt }: { source: string; alt: string }) {
  // A picture shown through <img> must declare the SVG namespace, and model-written SVG often leaves it out.
  const sanitized = sanitizeSvg(source);
  const clean = /<svg[^>]*\sxmlns\s*=/.test(sanitized) ? sanitized : sanitized.replace(/<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"');
  if (!clean.includes('<svg')) return <p className="text-sm text-muted">This picture could not be shown.</p>;
  return <img alt={alt} className="max-w-full" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(clean)}`} />;
}

/** A Mermaid diagram, rendered with strict security and sanitized again before display. */
export function SafeMermaid({ source, caption }: { source: string; caption?: string }) {
  const id = `mmd${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setSvg(null);
    setFailed(false);
    if (source.length > MAX_MERMAID_CHARS) {
      setFailed(true);
      return;
    }
    void (async () => {
      try {
        const mermaid = (await import('mermaid')).default;
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', htmlLabels: false, flowchart: { htmlLabels: false }, theme: 'neutral' });
        const out = await mermaid.render(id, source);
        // Mermaid turns `click` lines into links that open whatever they name. A diagram is only a picture here, so they go; their boxes stay.
        if (!cancelled) setSvg(DOMPurify.sanitize(out.svg, { USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS: ['script', 'foreignObject', 'a', 'image'] }));
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, source]);

  if (failed) return <p className="text-sm text-muted">This diagram could not be drawn.</p>;
  if (!svg) return <p className="text-sm text-muted">Drawing the diagram…</p>;
  return (
    <figure>
      {/* To a screen reader the drawing is one picture, named by what it shows; its boxes and lines are not read out one by one. */}
      {/* A diagram is drawn in dark ink for a light page. On a dark page it keeps a sheet of white under it, or its arrows and labels could not be seen. */}
      <div className="overflow-x-auto rounded-xl bg-white p-3" role="img" aria-label={caption ?? 'A diagram'}>
        <div aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />
      </div>
      {caption && <figcaption className="mt-1 text-sm text-muted">{caption}</figcaption>}
    </figure>
  );
}
