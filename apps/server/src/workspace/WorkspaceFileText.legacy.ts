/**
 * E4b legacy encodings: chosen only on unambiguous evidence, then confirmed by decoding the
 * whole file. Japanese is recognised by kana (unique to Japanese) in a strict Shift_JIS or
 * EUC-JP decode, unless the same bytes read better as Korean (EUC-KR Hangul, whose jamo
 * row overlaps EUC-JP kana); Western European text by sparse, isolated high bytes that
 * decode as Windows-1252 letters and punctuation, never as symbols inside a word (which is
 * what Latin-2 letters such as ž or ť turn into), and whose letters all belong to one
 * Western language (Windows-1250 Czech or Slovak letters read as a mix of them). Anything
 * else (Chinese, Korean, Cyrillic, Greek…) is left unidentified rather than guessed: the file opens read only and "Reopen with
 * encoding…" (E4d) lets the user choose. Decoding uses the runtime's WHATWG `TextDecoder`,
 * so no third-party code is involved; a runtime without a label leaves the file unidentified.
 *
 * @module WorkspaceFileText.legacy
 */
import {
  WINDOWS_1252_HIGH,
  type LegacyEncoding as SharedLegacyEncoding,
} from "@bigbud/shared/textEncoding.legacy";

export type LegacyEncoding = SharedLegacyEncoding;

/** How much of the file the statistics look at; the confirming decode covers all of it. */
const SAMPLE_BYTES = 256 * 1024;

type DecoderLabel = NonNullable<ConstructorParameters<typeof TextDecoder>[0]>;

/** What decoding needs from a decoder (the runtime's, or the Windows-1252 one below). */
export interface StreamDecoder {
  decode(input?: Uint8Array, options?: { stream?: boolean }): string;
}

// Windows-1252 0x80-0x9F (`WINDOWS_1252_HIGH`): Node decodes the `windows-1252` label as
// ISO-8859-1 (C1 controls there), so this code page is decoded here, the same in every
// runtime. The five undefined bytes stay C1 controls and never pass as text.
const C1_RANGE = /[\u0080-\u009f]/g;

const windows1252: StreamDecoder = {
  decode: (input = new Uint8Array()) =>
    Buffer.from(input.buffer, input.byteOffset, input.byteLength)
      .toString("latin1")
      .replace(C1_RANGE, (char) => WINDOWS_1252_HIGH.charAt(char.charCodeAt(0) - 0x80)),
};

/**
 * Node's ICU Shift_JIS decoder swaps three ASCII controls (0x1A as U+001C, 0x1C as U+007F, 0x7F
 * as U+001A: the IBM table), where WHATWG, Bun and browsers decode every byte below 0x80 as
 * itself. None of the three is ever a trail byte, so the swap is undone on the decoded text and
 * a file opens (and round-trips through the shared encoder) the same in every runtime (E4c
 * second review, finding 11).
 */
/** Node's decoded code unit (0x1C, 0x7F, 0x1A) → the WHATWG one (0x1A, 0x1C, 0x7F). */
const SHIFT_JIS_ICU_CONTROLS: Readonly<Record<number, string>> = {
  0x1c: String.fromCharCode(0x1a),
  0x7f: String.fromCharCode(0x1c),
  0x1a: String.fromCharCode(0x7f),
};

function unswapControls(text: string): string {
  let out = "";
  let last = 0;
  for (let index = 0; index < text.length; index += 1) {
    const swapped = SHIFT_JIS_ICU_CONTROLS[text.charCodeAt(index)];
    if (swapped === undefined) continue;
    out += text.slice(last, index) + swapped;
    last = index + 1;
  }
  return last === 0 ? text : out + text.slice(last);
}

function swapsShiftJisControls(): boolean {
  try {
    return new TextDecoder("shift_jis" as DecoderLabel).decode(Uint8Array.of(0x7f)) !== "\u007f";
  } catch {
    return false;
  }
}

let shiftJisSwap: boolean | undefined;

/** A strict decoder for any WHATWG label (Bun's types list only its built-in three). */
export function strictTextDecoder(label: string, ignoreBOM = false): StreamDecoder {
  if (label === "windows-1252") return windows1252;
  const decoder = new TextDecoder(label as DecoderLabel, { fatal: true, ignoreBOM });
  if (label !== "shift_jis" || !(shiftJisSwap ??= swapsShiftJisControls())) return decoder;
  return {
    decode: (input, options) => unswapControls(decoder.decode(input, options)),
  };
}

function decodeSample(label: LegacyEncoding | "euc-kr", sample: Uint8Array): string | undefined {
  try {
    // `stream` tolerates a character cut at the end of the sample.
    return strictTextDecoder(label).decode(sample, { stream: true });
  } catch {
    return undefined;
  }
}

interface JapaneseScore {
  /** Share of the non-ASCII characters that read as Japanese, or 0 when it isn't Japanese. */
  readonly share: number;
  readonly kanaShare: number;
}

function japaneseScore(text: string): JapaneseScore {
  let nonAscii = 0;
  let kana = 0;
  let japanese = 0;
  let halfWidth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) continue;
    nonAscii += 1;
    if (code >= 0x3040 && code <= 0x30ff) {
      kana += 1;
      japanese += 1;
    } else if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff01 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffef)
    ) {
      japanese += 1;
    } else if (code >= 0xff61 && code <= 0xff9f) {
      halfWidth += 1;
    }
  }
  if (nonAscii === 0 || kana === 0) return { share: 0, kanaShare: 0 };
  const share = japanese / nonAscii;
  return {
    share: share >= 0.85 && halfWidth / nonAscii <= 0.1 ? share : 0,
    kanaShare: kana / nonAscii,
  };
}

/** Share of the non-ASCII characters that are Hangul syllables when read as EUC-KR. */
function koreanShare(sample: Uint8Array): number {
  const text = decodeSample("euc-kr", sample);
  if (text === undefined) return 0;
  let nonAscii = 0;
  let hangul = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) continue;
    nonAscii += 1;
    if (code >= 0xac00 && code <= 0xd7a3) hangul += 1;
  }
  return nonAscii === 0 ? 0 : hangul / nonAscii;
}

/** C1 controls: what Windows-1252's five undefined bytes decode to; never in real text. */
const C1_CONTROL = /[\u0080-\u009f]/;

const LETTER = /\p{L}/u;
const isAsciiLetter = (code: number) => (code | 0x20) >= 0x61 && (code | 0x20) <= 0x7a;

/**
 * Windows-1252 symbols whose bytes are Central European letters in Windows-1250 or
 * ISO-8859-2 (`ľ`, `Ľ`, `ą`, `Ą`, `ł`, `Ł`, `Ż`); next to a letter they are a word, not a sign.
 */
const CENTRAL_EUROPEAN_SYMBOLS = new Set("¾¼¹¥³£¯");

/**
 * A non-letter (¾, », ¹…) between two ASCII letters, or one of `CENTRAL_EUROPEAN_SYMBOLS`
 * beside one: a letter of another code page.
 */
function symbolInsideWord(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80 || LETTER.test(text.charAt(index))) continue;
    const before = isAsciiLetter(text.charCodeAt(index - 1));
    const after = isAsciiLetter(text.charCodeAt(index + 1));
    if (before && after) return true;
    if ((before || after) && CENTRAL_EUROPEAN_SYMBOLS.has(text.charAt(index))) return true;
  }
  return false;
}

/**
 * The accented letters each Western European language writes (lowercase; é everywhere as a
 * loan). Windows-1252 shares its byte values with Windows-1250 and ISO-8859-2, where the
 * same bytes are Czech, Slovak, Polish or Hungarian letters (`ì`/`ě`, `ø`/`ř`, `è`/`č`,
 * `ò`/`ň`, `ï`/`ď`...). Real Western text uses one language's set; Central European text read
 * as Windows-1252 mixes letters no one language has (Czech "děkuji … Přeji … večer" reads as
 * "dìkuji … Pøeji … veèer": ì, ø and è together).
 */
const WESTERN_LETTER_SETS = [
  "àâæçéèêëîïôœùûüÿ", // French
  "äöüßé", // German
  "áéíóúñü", // Spanish
  "áâãàçéêíóôõúü", // Portuguese
  "àèéìòùî", // Italian
  "éèëïóöü", // Dutch
  "àçéèíïòóúü", // Catalan
  "åäöé", // Swedish, Finnish
  "æøåéó", // Danish, Norwegian
  "áðéíóúýþæö", // Icelandic
].map((letters) => new Set(letters));

/** Every accented letter of `text` belongs to one Western European language's set. */
function oneWesternLanguage(text: string): boolean {
  const letters = new Set<string>();
  for (const char of text) {
    if (char.charCodeAt(0) >= 0x80 && LETTER.test(char)) letters.add(char.toLowerCase());
  }
  return WESTERN_LETTER_SETS.some((set) => [...letters].every((letter) => set.has(letter)));
}

/**
 * Western European single-byte text: few high bytes, nearly all standing alone in words,
 * decoding to letters of one Western language (see `WESTERN_LETTER_SETS`). A file mixing
 * two such languages is left unidentified too: the price of never misreading Central
 * European text.
 */
function isWestern(sample: Uint8Array): boolean {
  let high = 0;
  let adjacent = 0;
  for (let index = 0; index < sample.length; index += 1) {
    if (sample[index]! < 0x80) continue;
    high += 1;
    if ((sample[index - 1] ?? 0) >= 0x80 || (sample[index + 1] ?? 0) >= 0x80) adjacent += 1;
  }
  if (high === 0 || adjacent > high * 0.4) return false;
  const text = decodeSample("windows-1252", sample);
  return (
    text !== undefined &&
    !C1_CONTROL.test(text) &&
    !symbolInsideWord(text) &&
    oneWesternLanguage(text)
  );
}

/** The legacy encoding the bytes are in, when the evidence is unambiguous. */
export function detectLegacyEncoding(bytes: Uint8Array): LegacyEncoding | undefined {
  const sample = bytes.subarray(0, SAMPLE_BYTES);
  const scores = (["shift_jis", "euc-jp"] as const)
    .map((label) => {
      const text = decodeSample(label, sample);
      const score = text === undefined ? { share: 0, kanaShare: 0 } : japaneseScore(text);
      return { label, share: score.share, kanaShare: score.kanaShare };
    })
    .filter((candidate) => candidate.share > 0)
    .toSorted((left, right) => right.share - left.share);
  const [best, second] = scores;
  if (best) {
    if (second && second.share === best.share) return undefined;
    // Japanese prose is about half kana; Korean read as EUC-JP has a few (its jamo) among
    // many "kanji" that are really Hangul syllables. Unsure: leave it unidentified.
    if (best.kanaShare < 0.5 && koreanShare(sample) >= 0.5) return undefined;
    return best.label;
  }
  return isWestern(sample) ? "windows-1252" : undefined;
}

/** C1 controls never pass as Windows-1252 text. */
export const hasC1Control = (text: string) => C1_CONTROL.test(text);
