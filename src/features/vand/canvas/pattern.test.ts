import { describe, expect, it } from "vitest";
import {
  PATTERN_MAX_BYTES, PATTERN_SAMPLE_RATE, PATTERN_VOICES, createPattern, matchPatternPrompt,
  normalizePattern, patternDuration, renderPattern,
} from "./pattern";

function singleNote(voice: typeof PATTERN_VOICES[number] = "tone") {
  const pattern = createPattern();
  const track = pattern.tracks.find(item => item.voice === voice)!;
  track.steps[0] = 0.6;
  return pattern;
}
function pcm(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Array.from({ length: (bytes.length - 44) / 2 }, (_, index) => view.getInt16(44 + index * 2, true));
}

describe("local pattern data", () => {
  it("starts with independently allocated blank tracks", () => {
    const first = createPattern();
    const second = createPattern();
    expect(first.tracks.map(track => track.voice)).toEqual([...PATTERN_VOICES]);
    expect(first.tracks.every(track => track.steps.length === 16 && track.steps.every(value => value === 0))).toBe(true);
    first.tracks[0].steps[0] = 1;
    expect(second.tracks[0].steps[0]).toBe(0);
    expect(first.tracks[1].steps[0]).toBe(0);
    expect(patternDuration(second)).toBeCloseTo(2.4);
  });

  it("bounds malformed persisted data and rebuilds missing tracks and pitches", () => {
    const value = normalizePattern({
      bpm: -5, bars: 300, volume: Number.NaN, swing: 50, style: "missing", seed: -1,
      tracks: [{ voice: "tone", steps: [0.5, Number.NaN, -3, 12], notes: [60, 500, Number.POSITIVE_INFINITY],
        volume: 8, decay: -5, waveform: "remote" }],
    });
    expect(value).toMatchObject({ version: 1, bpm: 40, bars: 8, volume: 0.65, swing: 0.45, style: "minimal", seed: 1 });
    expect(value.tracks).toHaveLength(6);
    expect(value.tracks[5]).toMatchObject({ volume: 1, decay: 0.04, waveform: "sine" });
    expect(value.tracks[5].steps.slice(0, 4)).toEqual([0.5, 0, 0, 1]);
    expect(value.tracks[5].notes.slice(0, 3)).toEqual([60, 96, 60]);
    expect(value.tracks.every(track => track.steps.length === 128 && track.notes.length === 128)).toBe(true);
    expect(normalizePattern(null)).toEqual(createPattern());
    expect(normalizePattern({ tracks: [null, false, { voice: "tone", enabled: false }] }).tracks[5].enabled).toBe(false);
  });

  it("resizes without mutating the source or adding notes", () => {
    const source = singleNote();
    const extended = normalizePattern({ ...source, bars: 3 });
    expect(extended.tracks[5].steps).toHaveLength(48);
    expect(extended.tracks[5].steps[0]).toBe(0.6);
    expect(extended.tracks[5].steps.slice(16).every(value => value === 0)).toBe(true);
    expect(source.tracks[5].steps).toHaveLength(16);
    expect(normalizePattern(JSON.parse(JSON.stringify(extended)))).toEqual(extended);
  });

  it.each([
    ["温暖慵懒 86 BPM 2小节", "warm", 86, 2],
    ["ambient slow 4 bars", "ambient", 72, 4],
    ["전자 댄스 템포 132 3마디", "dance", 132, 3],
    ["broken beat bpm: 108", "broken", 108, 1],
    ["极简 速度 90", "minimal", 90, 1],
  ])("matches local parameters for %s without composing", (prompt, style, bpm, bars) => {
    const result = matchPatternPrompt(String(prompt), createPattern());
    expect(result).toMatchObject({ style, bpm, bars });
    expect(result.tracks.every(track => track.steps.every(value => value === 0))).toBe(true);
  });

  it("retains the isolated manually edited note when matching a prompt", () => {
    const source = singleNote();
    source.tracks[5].notes[0] = 64;
    const result = matchPatternPrompt("warm, 88 bpm", source);
    expect(result.tracks[5].steps).toEqual(source.tracks[5].steps);
    expect(result.tracks[5].notes).toEqual(source.tracks[5].notes);
    expect(result.tracks[5].waveform).toBe("soft");
    expect(source.bpm).toBe(100);
  });
});

describe("PCM16 WAV rendering using blank patterns and isolated notes", () => {
  it("writes a standard RIFF header and exact silent PCM payload", () => {
    const pattern = createPattern();
    const bytes = renderPattern(pattern);
    const header = new TextDecoder().decode(bytes.subarray(0, 44));
    const view = new DataView(bytes.buffer);
    expect(header.slice(0, 4)).toBe("RIFF");
    expect(header.slice(8, 16)).toBe("WAVEfmt ");
    expect(header.slice(36, 40)).toBe("data");
    expect(view.getUint32(4, true)).toBe(bytes.length - 8);
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(PATTERN_SAMPLE_RATE);
    expect(view.getUint32(28, true)).toBe(PATTERN_SAMPLE_RATE * 2);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(bytes.length - 44);
    expect(bytes.length).toBe(44 + Math.round(patternDuration(pattern) * PATTERN_SAMPLE_RATE) * 2);
    expect(bytes.subarray(44).every(sample => sample === 0)).toBe(true);
  });

  it.each(PATTERN_VOICES)("renders one isolated %s with deterministic bounded samples and fade-out", voice => {
    const source = singleNote(voice);
    const before = structuredClone(source);
    const bytes = renderPattern(source);
    const samples = pcm(bytes);
    expect(samples.some(sample => sample !== 0)).toBe(true);
    expect(samples.every(sample => Number.isFinite(sample) && sample >= -32768 && sample <= 32767)).toBe(true);
    expect(samples[0]).toBe(0);
    expect(samples[samples.length - 1]).toBe(0);
    expect(samples.slice(Math.ceil(PATTERN_SAMPLE_RATE * 1.3)).every(sample => sample === 0)).toBe(true);
    const repeated = renderPattern(source);
    expect(repeated.length).toBe(bytes.length);
    expect(repeated.every((byte, index) => byte === bytes[index])).toBe(true);
    expect(source).toEqual(before);
  });

  it("honors silence from master volume, muted tracks, and track volume", () => {
    const source = singleNote();
    source.volume = 0;
    expect(renderPattern(source).subarray(44).every(sample => sample === 0)).toBe(true);
    source.volume = 1;
    source.tracks[5].enabled = false;
    expect(renderPattern(source).subarray(44).every(sample => sample === 0)).toBe(true);
    source.tracks[5].enabled = true;
    source.tracks[5].volume = 0;
    expect(renderPattern(source).subarray(44).every(sample => sample === 0)).toBe(true);
  });

  it("delays an isolated offbeat by the configured swing", () => {
    const source = singleNote();
    source.tracks[5].steps[0] = 0;
    source.tracks[5].steps[1] = 0.6;
    const straight = pcm(renderPattern(source));
    source.swing = 0.4;
    const swung = pcm(renderPattern(source));
    const first = (samples: number[]) => samples.findIndex(sample => sample !== 0);
    expect(first(swung) - first(straight)).toBeCloseTo(PATTERN_SAMPLE_RATE * 60 / source.bpm / 4 * source.swing, -1);
  });

  it("changes the isolated oscillator when its timbre or pitch changes", () => {
    const source = singleNote();
    const sine = renderPattern(source);
    source.tracks[5].waveform = "triangle";
    expect(renderPattern(source)).not.toEqual(sine);
    source.tracks[5].waveform = "sine";
    source.tracks[5].notes[0] = 69;
    expect(renderPattern(source)).not.toEqual(sine);
  });

  it("caps the longest supported blank export well below 20 MiB", () => {
    const source = normalizePattern({ bpm: 1, bars: 10_000 });
    const bytes = renderPattern(source);
    expect(patternDuration(source)).toBe(48);
    expect(bytes.length).toBe(4_233_644);
    expect(bytes.length).toBeLessThan(PATTERN_MAX_BYTES);
    expect(bytes.subarray(44).every(sample => sample === 0)).toBe(true);
  });
});
