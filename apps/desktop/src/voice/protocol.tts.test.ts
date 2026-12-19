import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { encodeVoiceFrame, VoiceFrames } from "./protocol";

it("exchanges the shared TTS golden frames across arbitrary byte boundaries", () => {
  const url = new URL("../../../../protocol/voice/tts.golden.json", import.meta.url);
  const fixtures: { header: number[]; json: string }[] = JSON.parse(readFileSync(url, "utf8"));
  const decoder = new VoiceFrames();
  const events: unknown[] = [];
  for (const { header, json } of fixtures) {
    const frame = Buffer.concat([Buffer.from(header), Buffer.from(json)]);
    expect(encodeVoiceFrame(JSON.parse(json))).toEqual(frame);
    for (const byte of frame) decoder.push(Buffer.from([byte]), (event) => events.push(event));
  }
  expect(events).toHaveLength(2);
  expect(events).toEqual(fixtures.map(({ json }) => JSON.parse(json)));
});
