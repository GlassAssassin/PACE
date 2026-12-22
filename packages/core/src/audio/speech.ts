// Speech (spec/10 §10.4): choosing a recognizer local-first, choosing a voice that stays on the
// computer, and tier-1 pronunciation feedback: the transcript against the target phrase, with the
// pauses and the pace. Pure rules; the browser does the listening and the speaking.
//
// Honesty rule: a recognizer makes mistakes even with native speakers. What it finds is offered as
// "possible issues to listen for", never as a score.
import type { SpeechTiming, SttEngineId } from './schema';

// ---- Speech-to-text: which engine, in the spec's order ----

export interface SttAvailability {
  /** The browser's on-device recognition says it can handle this language locally. */
  webSpeechLocal: boolean;
  /** The Whisper model has been downloaded and this build can run it. */
  whisperLocal: boolean;
  /** The optional engine for Chinese, Japanese and Korean has been downloaded and can run. */
  sherpaLocal: boolean;
  /** The browser has speech recognition that sends audio to its maker's servers. */
  webSpeechCloud: boolean;
  /** The learner has agreed, on this device, to that online recognition. */
  cloudConsent: boolean;
}

export interface SttChoice {
  engine: SttEngineId | null;
  /** True when audio leaves the computer. Only ever with consent. */
  online: boolean;
  /** Set when nothing local can listen but an online recognizer exists: it may be offered, clearly labeled. */
  canOfferOnline: boolean;
}

const CJK = /^(zh|ja|ko|yue|cmn)\b/i;

/** Local engines first, in the spec's order; the online one only where the learner opted in. */
export function chooseSttEngine(a: SttAvailability, language: string): SttChoice {
  const local = (engine: SttEngineId): SttChoice => ({ engine, online: false, canOfferOnline: false });
  if (a.webSpeechLocal) return local('web_speech_local');
  if (a.sherpaLocal && CJK.test(language)) return local('sherpa_local');
  if (a.whisperLocal) return local('whisper_local');
  if (a.sherpaLocal) return local('sherpa_local');
  if (a.webSpeechCloud && a.cloudConsent) return { engine: 'web_speech_cloud', online: true, canOfferOnline: false };
  return { engine: null, online: false, canOfferOnline: a.webSpeechCloud };
}

/** What the learner is told before an online recognizer is switched on. */
export const CLOUD_SPEECH_LABEL =
  'Online speech recognition sends the sound of your voice to the maker of your browser (Google for Chrome, Microsoft for Edge, Apple for Safari) to be turned into text. It is off unless you turn it on.';

// ---- Text-to-speech: local voices only, unless the learner agreed otherwise ----

export interface VoiceInfo {
  name: string;
  lang: string;
  /** True when the voice is computed on this computer. False: the text is sent to an online service. */
  localService: boolean;
}

const sameLanguage = (voiceLang: string, want: string): 0 | 1 | 2 => {
  const [v, w] = [voiceLang.toLowerCase().replace('_', '-'), want.toLowerCase()];
  if (v === w) return 2;
  return v.split('-')[0] === w.split('-')[0] ? 1 : 0;
};

export interface VoiceChoice {
  voice: VoiceInfo | null;
  /** Online voices for this language that could be used if the learner agreed. */
  remote: VoiceInfo[];
}

/** A voice for a language: a local one when there is one; an online one only with consent. */
export function pickVoice(voices: readonly VoiceInfo[], language: string, allowRemote: boolean): VoiceChoice {
  const ranked = voices.map((v) => ({ v, score: sameLanguage(v.lang, language) })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  const local = ranked.find((x) => x.v.localService)?.v ?? null;
  const remote = ranked.filter((x) => !x.v.localService).map((x) => x.v);
  return { voice: local ?? (allowRemote ? (remote[0] ?? null) : null), remote };
}

/** Local and online voices counted per language, for the capabilities object (spec/08 §8.2). */
export function voicesByLanguage(voices: readonly VoiceInfo[]): { local: Record<string, number>; remote: Record<string, number> } {
  const out = { local: {} as Record<string, number>, remote: {} as Record<string, number> };
  for (const v of voices) {
    const lang = v.lang.replace('_', '-');
    const into = v.localService ? out.local : out.remote;
    into[lang] = (into[lang] ?? 0) + 1;
  }
  return out;
}

export const REMOTE_VOICE_LABEL = 'An online voice sends the words to be spoken to the maker of your browser or system (Microsoft or Google) to be turned into sound. It is off unless you turn it on.';

// ---- Comparing a transcript with the target ----

const UNSPACED = /[぀-ヿ㐀-䶿一-鿿가-힯]/;

/** A phrase as a list of words to compare: lower case, no punctuation. Scripts written without spaces are split by character. */
export function speechWords(text: string): string[] {
  const clean = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^\p{L}\p{N}\p{M}'\s]/gu, ' ')
    .replace(/(^|\s)'+|'+(\s|$)/g, ' ')
    .trim();
  if (!clean) return [];
  const words = clean.split(/\s+/);
  return words.flatMap((w) => (UNSPACED.test(w) ? [...w] : [w]));
}

/** A word without its accents, for telling "a real difference" from "an accent the recognizer dropped". */
const bare = (word: string): string => word.normalize('NFD').replace(/\p{M}/gu, '');

export interface WordDiff {
  /** Target words the recognizer also heard, in order. */
  matched: number;
  total: number;
  /** A word heard in place of a target word. */
  swapped: { expected: string; heard: string }[];
  /** Target words not heard at all. */
  missing: string[];
  /** Words heard that are not in the target. */
  extra: string[];
}

/** Lines the transcript up against the target, word by word. A word that differs only by an accent counts as heard. */
export function diffWords(target: string, transcript: string): WordDiff {
  const [want, got] = [speechWords(target), speechWords(transcript)];
  const same = (a: string, b: string) => a === b || bare(a) === bare(b);
  // The longest run of words the two share, in order.
  const lcs: number[][] = Array.from({ length: want.length + 1 }, () => new Array<number>(got.length + 1).fill(0));
  for (let i = want.length - 1; i >= 0; i--) {
    for (let j = got.length - 1; j >= 0; j--) lcs[i]![j] = same(want[i]!, got[j]!) ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  }
  const diff: WordDiff = { matched: 0, total: want.length, swapped: [], missing: [], extra: [] };
  let [i, j] = [0, 0];
  let gapWant: string[] = [];
  let gapGot: string[] = [];
  const flush = () => {
    // Words left unmatched on both sides at the same place were heard as one another.
    const pairs = Math.min(gapWant.length, gapGot.length);
    for (let k = 0; k < pairs; k++) diff.swapped.push({ expected: gapWant[k]!, heard: gapGot[k]! });
    diff.missing.push(...gapWant.slice(pairs));
    diff.extra.push(...gapGot.slice(pairs));
    gapWant = [];
    gapGot = [];
  };
  while (i < want.length && j < got.length) {
    if (same(want[i]!, got[j]!)) {
      flush();
      diff.matched++;
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) gapWant.push(want[i++]!);
    else gapGot.push(got[j++]!);
  }
  gapWant.push(...want.slice(i));
  gapGot.push(...got.slice(j));
  flush();
  return diff;
}

/** The diff against whichever accepted wording the transcript is closest to. */
export function bestDiff(targets: readonly string[], transcript: string): { target: string; diff: WordDiff } {
  const all = targets.map((target) => ({ target, diff: diffWords(target, transcript) }));
  const cost = (d: WordDiff) => d.swapped.length + d.missing.length + d.extra.length;
  return all.sort((a, b) => cost(a.diff) - cost(b.diff))[0]!;
}

export const wholePhraseHeard = (d: WordDiff): boolean => d.total > 0 && d.matched === d.total && d.extra.length === 0;

// ---- Tier-1 pronunciation feedback ----

export const SPEECH_LIMITS = {
  /** A silence inside a phrase at least this long is mentioned. */
  pauseMs: 700,
  /** Words a minute outside this range are mentioned. */
  slowWpm: 70,
  fastWpm: 230,
} as const;

/** What a learner is told above the list, every time. */
export const PRONUNCIATION_CAVEAT = 'Speech recognizers make mistakes, even with native speakers. Treat these as things to listen for, not as a mark.';

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

/**
 * Tier 1: what the transcript and the timing suggest. Each line is something to listen for when
 * trying again. There is no number and no verdict on how good it sounded.
 */
export function possibleIssues(diff: WordDiff, timing: SpeechTiming | null): string[] {
  const issues: string[] = [];
  for (const s of diff.swapped.slice(0, 4)) issues.push(`The recognizer heard “${s.heard}” where the phrase has “${s.expected}”.`);
  for (const w of diff.missing.slice(0, 4)) issues.push(`“${w}” was not heard.`);
  for (const w of diff.extra.slice(0, 3)) issues.push(`An extra word was heard: “${w}”.`);
  if (timing) {
    const long = timing.pauses.filter((p) => p.ms >= SPEECH_LIMITS.pauseMs);
    if (long.length === 1) issues.push(`There was a pause of about ${seconds(long[0]!.ms)} partway through.`);
    if (long.length > 1) issues.push(`There were ${long.length} pauses partway through, the longest about ${seconds(Math.max(...long.map((p) => p.ms)))}.`);
    const words = diff.total;
    if (words >= 3 && timing.duration_ms >= 400) {
      // Pace is words over the whole phrase, pauses and all: the same stretch of time the sentence names.
      const wpm = words / (timing.duration_ms / 60_000);
      if (wpm < SPEECH_LIMITS.slowWpm) issues.push(`It took ${seconds(timing.duration_ms)}, which is slower than everyday speech.`);
      if (wpm > SPEECH_LIMITS.fastWpm) issues.push(`It took ${seconds(timing.duration_ms)}, which is faster than everyday speech.`);
    }
  }
  return issues;
}

/**
 * The tiers of pronunciation feedback (spec/10 §10.4). Tier 1 is always there. Tiers 2 to 4 each
 * need something this build only lists in the download manager or does not have at all.
 */
export const PRONUNCIATION_TIERS = [
  { tier: 1, name: 'Transcript, pauses and pace', needs: [] as string[], built: true },
  { tier: 2, name: 'Possible issues on single sounds', needs: ['model:wav2vec2-phoneme', 'model:cmudict'], built: false },
  { tier: 3, name: 'Mandarin tones from the pitch of your voice', needs: ['mic'], built: false },
  { tier: 4, name: 'A critique from an AI model that can hear', needs: ['an audio-capable AI engine'], built: false },
] as const;
