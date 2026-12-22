// External links come only from this allowlist (spec/09 §9.12). Anything else is shown as plain text.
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

/** Returns the URL when it is https and on the allowlist, otherwise null. */
export function allowedLink(href: string | undefined, allowlist: string[] = LINK_ALLOWLIST): string | null {
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  return allowlist.some((d) => host === d || host.endsWith(`.${d}`)) ? url.toString() : null;
}
