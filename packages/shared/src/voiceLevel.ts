/** The microphone already records while the model loads, so users can keep speaking. */
export const VOICE_WARMING_LABEL = "Warming up, keep talking";

/** Maps a microphone mean-square level to a 0–1 waveform height; raw speech levels are tiny. */
export function voiceLevelDisplay(level: number): number {
  if (!Number.isFinite(level)) return 0;
  return Math.min(1, Math.sqrt(Math.max(0, level)) * 2);
}
