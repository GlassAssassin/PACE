// Where the stroke data is, and reading one character from it (spec/10 §10.7). Node only.
//
// The data sets are npm packages pinned to an exact version in `packages/core/package.json`. They
// are installed with the app and read from its own folder: nothing is fetched while the app runs.
// Each package carries its license files, and a script counts as installed only when the package
// is the pinned version AND its license file is beside the data. If a package is missing, that
// script is simply not available: the exercise is not offered to the lesson builder, and a lesson
// that asks for it is refused.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { readStrokeChar, scriptAllows, STROKE_SCRIPT_NAMES, STROKE_SCRIPTS, type StrokeChar, type StrokeScript } from './data';

export interface StrokeDataSet {
  script: StrokeScript;
  /** The npm package that holds one JSON file per character. */
  package: string;
  /** The exact version this build was written and tested against. */
  version: string;
  /** The license, in a few words, for the notices and the lesson builder's notes. */
  license: string;
  /** The license file that must be beside the data, relative to the package folder. */
  licenseFile: string;
  source: string;
}

export const STROKE_DATA_SETS: Record<StrokeScript, StrokeDataSet> = {
  zh: {
    script: 'zh',
    package: 'hanzi-writer-data',
    version: '2.0.1',
    license: 'Arphic Public License',
    licenseFile: 'ARPHICPL.TXT',
    source: 'Make Me a Hanzi, from fonts by Arphic Technology',
  },
  ja: {
    script: 'ja',
    package: '@k1low/hanzi-writer-data-jp',
    version: '0.8.0',
    license: 'Arphic Public License and LGPL-3.0-or-later',
    licenseFile: 'licenses/COPYING.txt',
    source: 'AnimCJK, itself from Make Me a Hanzi and fonts by Arphic Technology',
  },
};

const require = createRequire(import.meta.url);

/** The folder of an installed, pinned data set with its license beside it, or null. */
function packageDir(set: StrokeDataSet): string | null {
  try {
    const manifest = require.resolve(`${set.package}/package.json`);
    const dir = dirname(manifest);
    const version = (JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown }).version;
    if (version !== set.version) return null;
    return existsSync(join(dir, set.licenseFile)) ? dir : null;
  } catch {
    return null;
  }
}

type Roots = Partial<Record<StrokeScript, string | null>>;
let overridden: Roots | null = null;
let found: Roots | null = null;
const cache = new Map<string, StrokeChar | null>();
const CACHE_MAX = 2000;

/**
 * Points the app at other folders, or at none (`{}`), in place of the installed packages; `null`
 * goes back to them. For tests, which need to see what happens when the data is not there.
 */
export function useStrokeDataRoots(roots: Roots | null): void {
  overridden = roots;
  found = null;
  cache.clear();
}

function roots(): Roots {
  if (overridden) return overridden;
  found ??= Object.fromEntries(STROKE_SCRIPTS.map((s) => [s, packageDir(STROKE_DATA_SETS[s])]));
  return found;
}

/** The scripts whose stroke data is installed on this computer. */
export const installedStrokeScripts = (): StrokeScript[] => STROKE_SCRIPTS.filter((s) => !!roots()[s]);

export interface StrokeScriptCapability {
  script: StrokeScript;
  name: string;
  /** Where the strokes come from, so nobody takes them for the model's own. */
  data: string;
}

/** What the lesson builder is told about each installed script (`capabilities.stroke_scripts`). */
export const strokeScriptCapabilities = (): StrokeScriptCapability[] =>
  installedStrokeScripts().map((script) => ({ script, name: STROKE_SCRIPT_NAMES[script], data: `${STROKE_DATA_SETS[script].package} ${STROKE_DATA_SETS[script].version}` }));

/** A character's file is small. Anything larger is not one. */
const MAX_FILE_BYTES = 400_000;

/**
 * One character's strokes from the installed data, or null when the script is not installed, the
 * data has no such character, or its record cannot be trusted. The file's name is the character
 * itself, and only a single kana or ideograph is ever looked up, so no path can be made from it.
 */
export function loadStrokeChar(script: StrokeScript, char: string): StrokeChar | null {
  const dir = roots()[script];
  if (!dir || !scriptAllows(script, char)) return null;
  const key = `${script}:${char}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  let read: StrokeChar | null = null;
  try {
    const file = join(dir, `${char}.json`);
    const stat = statSync(file);
    if (stat.isFile() && stat.size <= MAX_FILE_BYTES) read = readStrokeChar(script, char, JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    read = null;
  }
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(key, read);
  return read;
}

/** The characters of an exercise, each from the data. A character the data lacks is null. */
export const loadStrokeChars = (script: StrokeScript, chars: readonly string[]): (StrokeChar | null)[] => chars.map((c) => loadStrokeChar(script, c));
