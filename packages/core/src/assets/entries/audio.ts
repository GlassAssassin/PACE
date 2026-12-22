// The assets the sound-input track would use (spec/10 §10.2 to §10.4).
//
// NONE OF THESE IS PINNED, so none can be downloaded yet. Pinning needs each file's exact size and
// SHA-256, which can only be had by fetching it once, and the session that wrote this was told not
// to download anything. `scripts/asset-pin.mjs` prints the `files` lines for a list of addresses;
// the owner runs it, checks the source and the license, and pastes the lines in. Sizes below are
// approximate and are shown as such.
import type { AssetEntry } from '../manifest';

const MB = 1024 * 1024;
const NO_ENGINE = 'Listed so you can see what is planned. This version cannot run it yet.';

export const AUDIO_ASSETS: AssetEntry[] = [
  {
    id: 'whisper-base',
    name: 'Whisper base (speech to text, many languages)',
    version: 'unpinned',
    enables: 'Speech recognition on this computer for speaking exercises, with no audio leaving it.',
    license: { spdx: 'MIT', url: 'https://github.com/openai/whisper/blob/main/LICENSE' },
    homepage: 'https://huggingface.co/onnx-community/whisper-base',
    files: [],
    approxBytes: 80 * MB,
    usedBy: 'Speaking exercises (speak_phrase)',
    notUsedYet: NO_ENGINE,
  },
  {
    id: 'moonshine-base-en',
    name: 'Moonshine base (speech to text, English)',
    version: 'unpinned',
    enables: 'Faster speech recognition on this computer for English speaking exercises.',
    license: { spdx: 'MIT', url: 'https://github.com/usefulsensors/moonshine/blob/main/LICENSE' },
    homepage: 'https://github.com/usefulsensors/moonshine',
    files: [],
    approxBytes: 65 * MB,
    usedBy: 'Speaking exercises (speak_phrase), English only',
    notUsedYet: NO_ENGINE,
  },
  {
    id: 'silero-vad',
    name: 'Silero voice activity detector',
    version: 'unpinned',
    enables: 'Knowing exactly when you start and stop speaking, so recordings are trimmed well.',
    license: { spdx: 'MIT', url: 'https://github.com/snakers4/silero-vad/blob/master/LICENSE' },
    homepage: 'https://github.com/snakers4/silero-vad',
    files: [],
    approxBytes: Math.round(2.3 * MB),
    usedBy: 'Speaking exercises (start and end of speech)',
    notUsedYet: 'Listed so you can see what is planned. This version finds the start and end of speech by loudness instead.',
  },
  {
    id: 'wav2vec2-phoneme',
    name: 'wav2vec2 phoneme recognizer',
    version: 'unpinned',
    enables: 'Pronunciation feedback on single sounds ("possible issues to listen for"), on this computer.',
    license: { spdx: 'Apache-2.0', url: 'https://huggingface.co/facebook/wav2vec2-lv-60-espeak-cv-ft' },
    homepage: 'https://huggingface.co/facebook/wav2vec2-lv-60-espeak-cv-ft',
    files: [],
    approxBytes: 320 * MB,
    usedBy: 'Pronunciation feedback, tier 2',
    notUsedYet: NO_ENGINE,
  },
  {
    id: 'cmudict',
    name: 'CMU Pronouncing Dictionary (English)',
    version: 'unpinned',
    enables: 'Reference pronunciations for English words, to compare single sounds against.',
    license: { spdx: 'BSD-2-Clause', url: 'https://github.com/cmusphinx/cmudict/blob/master/LICENSE' },
    homepage: 'https://github.com/cmusphinx/cmudict',
    files: [],
    approxBytes: Math.round(3.6 * MB),
    usedBy: 'Pronunciation feedback, tier 2',
    notUsedYet: NO_ENGINE,
  },
  {
    id: 'ipa-dict',
    name: 'ipa-dict (pronunciations for many languages)',
    version: 'unpinned',
    enables: 'Reference pronunciations for languages other than English.',
    license: { spdx: 'MIT', url: 'https://github.com/open-dict-data/ipa-dict/blob/master/LICENSE' },
    homepage: 'https://github.com/open-dict-data/ipa-dict',
    files: [],
    approxBytes: 40 * MB,
    usedBy: 'Pronunciation feedback, tier 2',
    notUsedYet: NO_ENGINE,
  },
  {
    id: 'basic-pitch',
    name: 'Basic Pitch (notes from a recording)',
    version: 'unpinned',
    enables: 'Checking strummed chords from a recorded take, after you finish playing. Approximate.',
    license: { spdx: 'Apache-2.0', url: 'https://github.com/spotify/basic-pitch/blob/main/LICENSE' },
    homepage: 'https://github.com/spotify/basic-pitch',
    files: [],
    approxBytes: 1 * MB,
    usedBy: 'Play-along with chords on a microphone (not built)',
    notUsedYet: NO_ENGINE,
  },
  {
    id: 'swiftf0',
    name: 'SwiftF0 (accurate pitch)',
    version: 'unpinned',
    enables: 'A more accurate way of hearing the pitch of a single note in a noisy room.',
    license: { spdx: 'MIT', url: 'https://github.com/lars76/swift-f0/blob/main/LICENSE' },
    homepage: 'https://github.com/lars76/swift-f0',
    files: [],
    approxBytes: Math.round(0.5 * MB),
    usedBy: 'Singing and single-note play-along ("accurate mode", not built)',
    notUsedYet: NO_ENGINE,
  },
];
