export const PATTERN_VOICES = ["kick", "snare", "hat", "clap", "bass", "tone"] as const;
export const PATTERN_STYLES = ["minimal", "warm", "dance", "ambient", "broken"] as const;
export const PATTERN_WAVEFORMS = ["sine", "triangle", "soft"] as const;
export const PATTERN_SAMPLE_RATE = 44_100;
export const PATTERN_MAX_BYTES = 20 * 1024 * 1024;
export const PATTERN_STEPS_PER_BAR = 16;

export type PatternVoice = typeof PATTERN_VOICES[number];
export type PatternStyle = typeof PATTERN_STYLES[number];
export type PatternWaveform = typeof PATTERN_WAVEFORMS[number];
export type PatternTrack = {
  voice: PatternVoice;
  enabled: boolean;
  volume: number;
  pitch: number;
  decay: number;
  waveform: PatternWaveform;
  /** Sixteenth-note velocities. Zero is a rest. */
  steps: number[];
  /** MIDI pitches per step for bass, synth, kick, and snare tuning. */
  notes: number[];
};
export type Pattern = {
  version: 1;
  bpm: number;
  bars: number;
  swing: number;
  volume: number;
  style: PatternStyle;
  seed: number;
  tracks: PatternTrack[];
};

const defaults: Record<PatternVoice, { pitch: number; decay: number; volume: number }> = {
  kick: { pitch: 43, decay: 0.36, volume: 0.9 },
  snare: { pitch: 55, decay: 0.18, volume: 0.55 },
  hat: { pitch: 78, decay: 0.07, volume: 0.3 },
  clap: { pitch: 60, decay: 0.14, volume: 0.4 },
  bass: { pitch: 36, decay: 0.32, volume: 0.65 },
  tone: { pitch: 60, decay: 0.55, volume: 0.4 },
};
const styles: Record<PatternStyle, { bpm: number; swing: number; density: number; waveform: PatternWaveform }> = {
  minimal: { bpm: 100, swing: 0, density: 0.6, waveform: "sine" },
  warm: { bpm: 82, swing: 0.18, density: 0.65, waveform: "soft" },
  dance: { bpm: 124, swing: 0, density: 1, waveform: "triangle" },
  ambient: { bpm: 64, swing: 0.06, density: 0.22, waveform: "sine" },
  broken: { bpm: 112, swing: 0.24, density: 0.85, waveform: "soft" },
};
const bounded = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" ? value as Record<string, unknown> : {};

/** Also used at the persistence boundary. Never trusts dimensions from saved data. */
export function normalizePattern(value?: unknown): Pattern {
  const input = record(value);
  const bars = Math.round(bounded(input.bars, 1, 1, 8));
  const count = bars * PATTERN_STEPS_PER_BAR;
  const savedTracks = Array.isArray(input.tracks) ? input.tracks.slice(0, 12).map(record) : [];
  return {
    version: 1,
    bpm: Math.round(bounded(input.bpm, 100, 40, 240)),
    bars,
    swing: bounded(input.swing, 0, 0, 0.45),
    volume: bounded(input.volume, 0.65, 0, 1),
    style: PATTERN_STYLES.includes(input.style as PatternStyle) ? input.style as PatternStyle : "minimal",
    seed: Math.round(bounded(input.seed, 1, 1, 0xffff_ffff)),
    tracks: PATTERN_VOICES.map(voice => {
      const saved = savedTracks.find(track => track.voice === voice) ?? {};
      const base = defaults[voice];
      const pitch = Math.round(bounded(saved.pitch, base.pitch, 24, 96));
      const steps = Array.isArray(saved.steps) ? saved.steps : [];
      const notes = Array.isArray(saved.notes) ? saved.notes : [];
      return {
        voice, pitch,
        enabled: saved.enabled !== false,
        volume: bounded(saved.volume, base.volume, 0, 1),
        decay: bounded(saved.decay, base.decay, 0.04, 1.2),
        waveform: PATTERN_WAVEFORMS.includes(saved.waveform as PatternWaveform)
          ? saved.waveform as PatternWaveform : "sine",
        steps: Array.from({ length: count }, (_, index) => bounded(steps[index], 0, 0, 1)),
        notes: Array.from({ length: count }, (_, index) => Math.round(bounded(notes[index], pitch, 24, 96))),
      };
    }),
  };
}

/** Empty by construction. Creating or mounting an editor never composes audio. */
export const createPattern = (): Pattern => normalizePattern();

export function patternDuration(pattern: Pattern): number {
  const value = normalizePattern(pattern);
  return value.bars * 4 * 60 / value.bpm;
}

/** This only changes parameters. Existing manual steps and pitches survive. */
export function matchPatternPrompt(prompt: string, pattern: Pattern): Pattern {
  const text = prompt.slice(0, 4000).toLowerCase();
  const current = normalizePattern(pattern);
  let style = current.style;
  if (/ambient|meditat|氛围|冥想|空灵|앰비언트|명상|공간감/.test(text)) style = "ambient";
  else if (/lo[- ]?fi|chill|warm|温暖|慵懒|复古|로파이|따뜻|차분/.test(text)) style = "warm";
  else if (/dance|electronic|club|house|舞曲|电子|댄스|일렉|클럽/.test(text)) style = "dance";
  else if (/broken|breakbeat|syncopat|碎拍|切分|브레이크|싱코페/.test(text)) style = "broken";
  else if (/minimal|简约|极简|미니멀/.test(text)) style = "minimal";
  const setting = styles[style];
  let bpm = setting.bpm;
  if (/fast|energetic|快速|激烈|빠른|활기/.test(text)) bpm = 136;
  if (/slow|relax|缓慢|舒缓|느린|편안/.test(text)) bpm = 72;
  const tempo = text.match(/\bbpm\s*[:=]?\s*(\d{2,3})(?!\d)|\b(\d{2,3})\s*bpm\b|(?:速度|템포)\s*[:=]?\s*(\d{2,3})(?!\d)/);
  const bars = text.match(/\b(\d{1,2})\s*(?:bars?\b|小节|마디)/);
  const nextBars = bars ? Number(bars[1]) : current.bars;
  const nextTracks = current.tracks.map(track => ({
    ...track,
    waveform: track.voice === "bass" || track.voice === "tone" ? setting.waveform : track.waveform,
  }));
  return normalizePattern({
    ...current, style, bpm: tempo ? Number(tempo[1] ?? tempo[2] ?? tempo[3]) : bpm,
    bars: nextBars,
    swing: /straight|平直|스윙 없이/.test(text) ? 0 : setting.swing,
    tracks: nextTracks,
  });
}

function randomSource(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}
const freshSeed = () => Math.floor(Math.random() * 0xffff_fffe) + 1;

/** Probabilistic rhythm only. No stored tunes, melodies, samples, or service calls. */
export function generatePattern(pattern: Pattern, seed = freshSeed()): Pattern {
  const current = normalizePattern({ ...pattern, seed });
  const random = randomSource(current.seed);
  const density = styles[current.style].density;
  const tracks = current.tracks.map(track => ({
    ...track,
    notes: track.notes.map(() => track.pitch),
    steps: track.steps.map((_, step) => {
      const beat = step % 4 === 0;
      const backbeat = step % 8 === 4;
      const chance: Record<PatternVoice, number> = {
        kick: beat ? 0.82 : 0.08,
        snare: backbeat ? 0.88 : 0.04,
        hat: step % 2 === 0 ? 0.85 : 0.22,
        clap: backbeat ? 0.24 : 0.01,
        bass: step % 8 === 0 ? 0.75 : 0.025,
        tone: beat ? 0.16 : 0.015,
      };
      const probability = current.style === "ambient" && track.voice === "tone" ? 0.14 : chance[track.voice] * density;
      return random() < probability ? Math.round((0.45 + random() * 0.5) * 100) / 100 : 0;
    }),
  }));
  if (!tracks.some(track => track.steps.some(Boolean))) tracks[0].steps[0] = 0.7;
  return { ...current, tracks };
}

export function varyPattern(pattern: Pattern, seed = freshSeed()): Pattern {
  const current = normalizePattern({ ...pattern, seed });
  const random = randomSource(current.seed);
  const tracks = current.tracks.map(track => ({
    ...track,
    steps: track.steps.map(velocity => {
      if (random() > 0.18) return velocity;
      if (velocity === 0) return random() < 0.35 ? 0.45 + random() * 0.35 : 0;
      if (random() < 0.3) return 0;
      return bounded(velocity + (random() - 0.5) * 0.3, velocity, 0.1, 1);
    }),
  }));
  const changed = tracks.some((track, index) => track.steps.some((value, step) => value !== current.tracks[index].steps[step]));
  if (!changed) {
    const track = Math.floor(random() * tracks.length);
    const step = Math.floor(random() * tracks[track].steps.length);
    tracks[track].steps[step] = tracks[track].steps[step] > 0 ? 0 : 0.65;
  }
  return { ...current, tracks };
}

function oscillator(phase: number, waveform: PatternWaveform): number {
  if (waveform === "triangle") return 2 / Math.PI * Math.asin(Math.sin(phase));
  if (waveform === "soft") return (Math.sin(phase) + 0.24 * Math.sin(phase * 2) + 0.1 * Math.sin(phase * 3)) / 1.34;
  return Math.sin(phase);
}

function addNote(samples: Float32Array, start: number, track: PatternTrack, pitch: number, velocity: number, seed: number) {
  const frequency = 440 * 2 ** ((pitch - 69) / 12);
  const duration = track.decay;
  const length = Math.min(Math.ceil(duration * PATTERN_SAMPLE_RATE), samples.length - start);
  const random = randomSource(seed);
  let previousNoise = 0;
  for (let frame = 0; frame < length; frame++) {
    const time = frame / PATTERN_SAMPLE_RATE;
    const phase = 2 * Math.PI * frequency * time;
    const noise = random() * 2 - 1;
    let sound: number;
    switch (track.voice) {
      case "kick":
        sound = Math.sin(2 * Math.PI * frequency * (0.45 * time + 0.55 * 0.028 * (1 - Math.exp(-time / 0.028))));
        break;
      case "snare": sound = noise * 0.8 + Math.sin(phase) * 0.2; break;
      case "hat": sound = (noise - previousNoise) * 0.5; break;
      case "clap": sound = noise * (0.45 + 0.55 * Math.exp(-((time % 0.014) / 0.003))); break;
      default: sound = oscillator(phase, track.waveform);
    }
    previousNoise = noise;
    const attack = Math.min(time / 0.003, 1);
    const release = Math.min(Math.max((duration - time) / 0.012, 0), 1);
    const envelope = attack * release * Math.exp(-5 * time / duration);
    samples[start + frame] += sound * envelope * velocity * track.volume;
  }
}

/** Mono 44.1 kHz PCM16 RIFF/WAVE. Pure, bounded, and silent until its caller plays it. */
export function renderPattern(pattern: Pattern): Uint8Array {
  const current = normalizePattern(pattern);
  const frames = Math.round(current.bars * 4 * 60 / current.bpm * PATTERN_SAMPLE_RATE);
  const byteLength = 44 + frames * 2;
  if (byteLength > PATTERN_MAX_BYTES) throw new RangeError("pattern_too_large");
  const samples = new Float32Array(frames);
  const stepSeconds = 60 / current.bpm / 4;
  for (const [trackIndex, track] of current.tracks.entries()) {
    if (!track.enabled || track.volume === 0 || current.volume === 0) continue;
    for (let step = 0; step < track.steps.length; step++) {
      const velocity = track.steps[step];
      if (velocity === 0) continue;
      const offset = step * stepSeconds + (step % 2) * current.swing * stepSeconds;
      addNote(samples, Math.round(offset * PATTERN_SAMPLE_RATE), track, track.notes[step], velocity,
        current.seed ^ Math.imul(trackIndex + 1, 65537) ^ Math.imul(step + 1, 8191));
    }
  }
  const bytes = new Uint8Array(byteLength);
  const view = new DataView(bytes.buffer);
  const writeText = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index++) bytes[offset + index] = text.charCodeAt(index);
  };
  writeText(0, "RIFF"); view.setUint32(4, byteLength - 8, true); writeText(8, "WAVE");
  writeText(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, PATTERN_SAMPLE_RATE, true);
  view.setUint32(28, PATTERN_SAMPLE_RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  writeText(36, "data"); view.setUint32(40, frames * 2, true);
  const fadeFrames = Math.round(PATTERN_SAMPLE_RATE * 0.005);
  for (let frame = 0; frame < frames; frame++) {
    const fade = Math.min(frame / fadeFrames, (frames - 1 - frame) / fadeFrames, 1);
    const value = Math.tanh(samples[frame] * current.volume * 0.5) * fade;
    view.setInt16(44 + frame * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  return bytes;
}
