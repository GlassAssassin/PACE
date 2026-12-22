// External links come only from this allowlist (spec/09 §9.12). The web app keeps the same list
// in apps/web/src/render/links.ts for rendering; a test keeps the two in step.
export const LINK_ALLOWLIST = [
  'wikipedia.org',
  'wiktionary.org',
  'developer.mozilla.org',
  'coe.int',
  'exercism.org',
  'docs.python.org',
  'viva.pressbooks.pub',
  'abrsm.org',
  'trinitycollege.com',
  'rcmusic.com',
  'docs.blender.org',
  'docs.gimp.org',
  'onetonline.org',
  'learn.microsoft.com',
];

/** Is this an https link to an allowlisted site? */
export function isAllowedLink(href: string, allowlist: readonly string[] = LINK_ALLOWLIST): boolean {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return allowlist.some((d) => host === d || host.endsWith(`.${d}`));
}

/** Every string inside a JSON value, however deeply nested. */
export function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) collectStrings(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) collectStrings(v, out);
  return out;
}

/** The links in generated content that are not on the allowlist. */
export function disallowedLinks(content: unknown, allowlist: readonly string[] = LINK_ALLOWLIST): string[] {
  const bad = new Set<string>();
  for (const raw of collectStrings(content)) {
    // An XML namespace (xmlns="http://www.w3.org/2000/svg") names a format; it is not a link.
    const s = raw.replace(/\bxmlns(?::[\w-]+)?\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
    const found: string[] = [];
    // Markdown link and image destinations, whatever they point at: [text](destination).
    for (const m of s.matchAll(/\]\(\s*<?([^)\s>]+)/g)) found.push(m[1]!);
    // Autolinks: <scheme:...> and <//host/...>.
    for (const m of s.matchAll(/<((?:[a-z][a-z0-9+.-]*:|\/\/)[^>\s]+)>/gi)) found.push(m[1]!);
    // Reference-style destinations: a line such as "[ref]: mailto:user@example.com".
    for (const m of s.matchAll(/^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*<?([^\s>]+)/gm)) found.push(m[1]!);
    // Bare addresses: any scheme://, a protocol-relative //host, or www.
    for (const m of s.matchAll(/(?:\b[a-z][a-z0-9+.-]*:\/\/|(?<![:\w/])\/\/(?=[\w-]+\.)|\bwww\.)[^\s<>()[\]"'`]+/gi)) found.push(m[0]);
    // A browser also reads https:/host, https:host and https:\\host as https://host.
    for (const m of s.matchAll(/\bhttps?:(?!\/\/)[\\/]*(?=[\w-]+\.)[^\s<>()[\]"'`]+/gi)) found.push(m[0]);
    for (const candidate of found) {
      const dest = candidate.replace(/[.,;:!?]+$/, '');
      if (!isAllowedLink(dest.startsWith('www.') ? `https://${dest}` : dest, allowlist)) bad.add(dest.slice(0, 120));
    }
  }
  return [...bad];
}
