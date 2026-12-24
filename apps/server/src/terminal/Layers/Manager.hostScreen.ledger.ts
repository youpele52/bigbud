/**
 * Maps host output sequences onto the manager's published output stream (plan §8.1, §9.1).
 *
 * Output events carry text, not sequences, and the drain coalesces chunks. Every char the
 * session queues for publication is counted (`arrived`), and each applied host sequence records
 * how many chars had arrived through it. Published output events are tagged with their end
 * offset in that same char space, so a subscriber can cut its stream exactly at a snapshot's
 * `through_sequence` and drop duplicates.
 *
 * @module Manager.hostScreen.ledger
 */

/** Recent sequences kept for splicing; a snapshot's sequence is always recent. */
const LEDGER_CAPACITY = 8_192;

export class TerminalHostOutputLedger {
  /** Chars queued for publication (in publication order). */
  private arrived = 0;
  /** Chars published to listeners. */
  private published = 0;
  private lastSequence = 0;
  private readonly sequences: number[] = [];
  private readonly offsets: number[] = [];
  private head = 0;

  get sequence(): number {
    return this.lastSequence;
  }

  get publishedChars(): number {
    return this.published;
  }

  /** Text queued for publication; called before `noteSequence` for the same chunk. */
  noteData(text: string): void {
    this.arrived += text.length;
  }

  /** An applied host sequence; every applied sequence is reported, even with no text. */
  noteSequence(sequence: number): void {
    if (sequence <= this.lastSequence) return;
    this.lastSequence = sequence;
    if (this.sequences.length < LEDGER_CAPACITY) {
      this.sequences.push(sequence);
      this.offsets.push(this.arrived);
      return;
    }
    this.sequences[this.head] = sequence;
    this.offsets[this.head] = this.arrived;
    this.head = (this.head + 1) % LEDGER_CAPACITY;
  }

  /** Records one published output event and returns its end offset. */
  notePublished(length: number): number {
    this.published += length;
    return this.published;
  }

  /**
   * Chars that arrived through `sequence`: `undefined` while it has not arrived yet, and 0 when
   * it is older than the ledger (everything retained is newer).
   */
  charsThrough(sequence: number): number | undefined {
    if (sequence > this.lastSequence) return undefined;
    return this.lookup(this.sequences, this.offsets, sequence) ?? 0;
  }

  /** The newest sequence whose output lies entirely within the first `chars` chars. */
  sequenceAtChars(chars: number): number | undefined {
    return this.lookup(this.offsets, this.sequences, chars);
  }

  /** Upper bound in logical ring order: empty chunks can share a char offset. */
  private lookup(keys: readonly number[], values: readonly number[], through: number) {
    const size = keys.length;
    if (!size) return undefined;
    const newest = this.head === 0 ? size - 1 : this.head - 1;
    if (keys[newest]! <= through) return values[newest];
    let low = 0;
    let high = size - 1;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (keys[(this.head + mid) % size]! <= through) low = mid + 1;
      else high = mid;
    }
    return low === 0 ? undefined : values[(this.head + low - 1) % size];
  }
}

/** End offsets of published host output events, keyed by the event object every listener sees. */
const publishedEnds = new WeakMap<object, number>();

export function tagTerminalHostOutput(event: object, end: number): void {
  publishedEnds.set(event, end);
}

export function terminalHostOutputEnd(event: object): number | undefined {
  return publishedEnds.get(event);
}
