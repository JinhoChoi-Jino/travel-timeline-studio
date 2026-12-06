import type { BgmPresetId } from '../types/timeline';

export interface BgmPresetMeta {
  id: Exclude<BgmPresetId, 'custom' | 'none'>;
  name: string;
  subtitle: string;
  bpm: number;
  mood: string;
}

export const BGM_PRESETS: BgmPresetMeta[] = [
  {
    id: 'calm-travel',
    name: '잔잔한 여행',
    subtitle: 'Lo-Fi Electric Piano · Warm Pad',
    bpm: 84,
    mood: 'Calm',
  },
  {
    id: 'upbeat-vlog',
    name: '경쾌한 브이로그',
    subtitle: 'Indie Acoustic Pluck · Soft Groove',
    bpm: 112,
    mood: 'Upbeat',
  },
  {
    id: 'emotional-piano',
    name: '감성 피아노',
    subtitle: 'Felt Piano Arpeggio · Shimmer',
    bpm: 74,
    mood: 'Emotional',
  },
];

const SAMPLE_RATE = 48000;
const renderedPresetCache = new Map<string, AudioBuffer>();
const renderedPresetUrlCache = new Map<string, string>();

/**
 * Configure Safari 17+ / iOS WebKit AudioSession to 'playback' so BGM plays
 * through the iPhone built-in speaker even when the hardware Silent Switch is ON
 * and recovers cleanly when AirPods/Bluetooth devices disconnect.
 */
export function ensurePlaybackAudioSession(): void {
  try {
    const nav = navigator as Navigator & { audioSession?: { type: string } };
    if (nav.audioSession && nav.audioSession.type !== 'playback') {
      nav.audioSession.type = 'playback';
    }
  } catch {
    // Non-fatal on browsers without AudioSession API
  }
}

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** Create a subtle stereo reverb impulse response buffer */
function createImpulseResponse(ctx: BaseAudioContext, durationSec = 1.8, decay = 2.4): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * durationSec);
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    let seed = ch === 0 ? 12345 : 67891;
    for (let i = 0; i < length; i++) {
      // Deterministic PRNG so offline renders are identical
      seed = (seed * 16807) % 2147483647;
      const white = (seed / 2147483647) * 2 - 1;
      data[i] = white * Math.pow(1 - i / length, decay);
    }
  }
  return impulse;
}

/** Schedule a warm electric piano / Rhodes voice */
function playWarmRhodes(
  ctx: OfflineAudioContext,
  dest: AudioNode,
  midi: number,
  start: number,
  duration: number,
  velocity: number
): void {
  const freq = midiToFreq(midi);
  const osc1 = ctx.createOscillator();
  const osc2 = ctx.createOscillator();
  const gain = ctx.createGain();
  const filter = ctx.createBiquadFilter();

  osc1.type = 'sine';
  osc1.frequency.setValueAtTime(freq, start);

  osc2.type = 'triangle';
  osc2.frequency.setValueAtTime(freq * 2, start);

  const overtoneGain = ctx.createGain();
  overtoneGain.gain.setValueAtTime(0.14 * velocity, start);
  overtoneGain.gain.exponentialRampToValueAtTime(0.001, start + Math.min(duration, 0.7));

  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(1400, start);
  filter.frequency.exponentialRampToValueAtTime(520, start + duration);

  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.linearRampToValueAtTime(velocity * 0.2, start + 0.025);
  gain.gain.exponentialRampToValueAtTime(velocity * 0.09, start + duration * 0.65);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration + 0.08);

  osc1.connect(filter);
  osc2.connect(overtoneGain);
  overtoneGain.connect(filter);
  filter.connect(gain);
  gain.connect(dest);

  osc1.start(start);
  osc2.start(start);
  osc1.stop(start + duration + 0.12);
  osc2.stop(start + duration + 0.12);
}

/** Schedule a crisp warm pluck note for Upbeat Vlog */
function playAcousticPluck(
  ctx: OfflineAudioContext,
  dest: AudioNode,
  midi: number,
  start: number,
  duration: number,
  velocity: number,
  pan = 0
): void {
  const freq = midiToFreq(midi);
  const osc = ctx.createOscillator();
  const sub = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  const panner = ctx.createStereoPanner();

  osc.type = 'triangle';
  osc.frequency.setValueAtTime(freq, start);
  sub.type = 'sine';
  sub.frequency.setValueAtTime(freq, start);

  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(2800, start);
  filter.frequency.exponentialRampToValueAtTime(600, start + duration);

  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.linearRampToValueAtTime(velocity * 0.22, start + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

  panner.pan.setValueAtTime(pan, start);

  osc.connect(filter);
  sub.connect(filter);
  filter.connect(gain);
  gain.connect(panner);
  panner.connect(dest);

  osc.start(start);
  sub.start(start);
  osc.stop(start + duration + 0.04);
  sub.stop(start + duration + 0.04);
}

/** Schedule a soft felt piano note */
function playFeltPiano(
  ctx: OfflineAudioContext,
  dest: AudioNode,
  midi: number,
  start: number,
  duration: number,
  velocity: number,
  pan = 0
): void {
  const freq = midiToFreq(midi);
  const osc1 = ctx.createOscillator();
  const osc2 = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  const panner = ctx.createStereoPanner();

  osc1.type = 'sine';
  osc1.frequency.setValueAtTime(freq, start);
  osc2.type = 'triangle';
  osc2.frequency.setValueAtTime(freq * 1.001, start);

  const mix2 = ctx.createGain();
  mix2.gain.setValueAtTime(0.28, start);

  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(1100 + velocity * 700, start);
  filter.frequency.exponentialRampToValueAtTime(380, start + duration);

  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.linearRampToValueAtTime(velocity * 0.24, start + 0.02);
  gain.gain.exponentialRampToValueAtTime(velocity * 0.06, start + duration * 0.55);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration + 0.15);

  panner.pan.setValueAtTime(pan, start);

  osc1.connect(filter);
  osc2.connect(mix2);
  mix2.connect(filter);
  filter.connect(gain);
  gain.connect(panner);
  panner.connect(dest);

  osc1.start(start);
  osc2.start(start);
  osc1.stop(start + duration + 0.2);
  osc2.stop(start + duration + 0.2);
}

/** Soft rounded kick drum */
function playSoftKick(ctx: OfflineAudioContext, dest: AudioNode, start: number, level = 0.28): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(115, start);
  osc.frequency.exponentialRampToValueAtTime(44, start + 0.11);

  gain.gain.setValueAtTime(level, start);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.18);

  osc.connect(gain);
  gain.connect(dest);
  osc.start(start);
  osc.stop(start + 0.2);
}

/** Delicate closed hi-hat / brush shaker */
function playSoftHat(
  ctx: OfflineAudioContext,
  dest: AudioNode,
  noiseBuffer: AudioBuffer,
  start: number,
  level = 0.055,
  duration = 0.045
): void {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer;
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.setValueAtTime(6500, start);

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(level, start);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

  src.connect(hp);
  hp.connect(gain);
  gain.connect(dest);
  src.start(start);
  src.stop(start + duration + 0.02);
}

function createNoiseBuffer(ctx: BaseAudioContext, seconds = 0.2): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let seed = 918273;
  for (let i = 0; i < len; i++) {
    seed = (seed * 16807) % 2147483647;
    data[i] = (seed / 2147483647) * 2 - 1;
  }
  return buf;
}

/**
 * Render a seamless, musical loop AudioBuffer for one of the 3 built-in BGM presets.
 */
export async function getPresetAudioBuffer(
  presetId: Exclude<BgmPresetId, 'custom' | 'none'>
): Promise<AudioBuffer> {
  const cached = renderedPresetCache.get(presetId);
  if (cached) return cached;

  if (presetId === 'calm-travel') {
    const bpm = 84;
    const beat = 60 / bpm;
    const bars = 4; // 16 beats (~11.43s seamless loop)
    const loopDuration = bars * 4 * beat;
    const ctx = new OfflineAudioContext(2, Math.ceil(loopDuration * SAMPLE_RATE), SAMPLE_RATE);

    const master = ctx.createGain();
    master.gain.value = 0.85;
    master.connect(ctx.destination);

    const reverb = ctx.createConvolver();
    reverb.buffer = createImpulseResponse(ctx, 1.8, 2.8);
    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.28;
    reverb.connect(wetGain);
    wetGain.connect(master);

    const dryBus = ctx.createGain();
    dryBus.connect(master);
    dryBus.connect(reverb);

    const noiseBuf = createNoiseBuffer(ctx);

    // Fmaj7 -> Em7 -> Dm7 -> Cmaj7
    const chords = [
      { bass: 41, notes: [57, 60, 64, 67] }, // Fmaj7
      { bass: 40, notes: [55, 59, 62, 67] }, // Em7
      { bass: 38, notes: [53, 57, 60, 64] }, // Dm7
      { bass: 36, notes: [52, 55, 59, 64] }, // Cmaj7
    ];

    chords.forEach((chord, barIdx) => {
      const barStart = barIdx * 4 * beat;
      // Warm sustained Rhodes chord
      chord.notes.forEach((n, ni) => {
        playWarmRhodes(ctx, dryBus, n, barStart + ni * 0.03, 3.6 * beat, 0.55);
      });
      // Gentle re-voicing on beat 3.5
      playWarmRhodes(ctx, dryBus, chord.notes[2] + 12, barStart + 2.5 * beat, 1.3 * beat, 0.26);
      playWarmRhodes(ctx, dryBus, chord.notes[3], barStart + 3.25 * beat, 0.7 * beat, 0.22);

      // Warm sub-bass
      playWarmRhodes(ctx, master, chord.bass, barStart, 3.7 * beat, 0.45);

      // Soft lo-fi pulse
      playSoftKick(ctx, master, barStart, 0.22);
      playSoftKick(ctx, master, barStart + 2.5 * beat, 0.16);
      for (let step = 0; step < 8; step++) {
        playSoftHat(ctx, master, noiseBuf, barStart + step * 0.5 * beat, step % 2 === 1 ? 0.045 : 0.022, 0.04);
      }
    });

    const rendered = await ctx.startRendering();
    renderedPresetCache.set(presetId, rendered);
    return rendered;
  }

  if (presetId === 'upbeat-vlog') {
    const bpm = 112;
    const beat = 60 / bpm;
    const bars = 4; // 16 beats (~8.57s seamless loop)
    const loopDuration = bars * 4 * beat;
    const ctx = new OfflineAudioContext(2, Math.ceil(loopDuration * SAMPLE_RATE), SAMPLE_RATE);

    const master = ctx.createGain();
    master.gain.value = 0.85;
    master.connect(ctx.destination);

    const reverb = ctx.createConvolver();
    reverb.buffer = createImpulseResponse(ctx, 1.1, 3.2);
    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.18;
    reverb.connect(wetGain);
    wetGain.connect(master);

    const dryBus = ctx.createGain();
    dryBus.connect(master);
    dryBus.connect(reverb);

    const noiseBuf = createNoiseBuffer(ctx);

    // Gmaj7 -> Dmaj7 -> Em7 -> Cmaj7
    const progression = [
      { bass: 43, arp: [59, 62, 66, 67, 71, 67, 66, 62] },
      { bass: 38, arp: [57, 61, 62, 66, 69, 66, 62, 61] },
      { bass: 40, arp: [59, 62, 64, 67, 71, 67, 64, 62] },
      { bass: 36, arp: [55, 59, 60, 64, 67, 64, 60, 59] },
    ];

    progression.forEach((bar, barIdx) => {
      const barStart = barIdx * 4 * beat;

      // Bouncy 8th-note pluck melody
      bar.arp.forEach((midi, idx) => {
        const t = barStart + idx * 0.5 * beat;
        const accent = idx % 2 === 0 ? 0.65 : 0.44;
        const pan = idx % 2 === 0 ? -0.22 : 0.22;
        playAcousticPluck(ctx, dryBus, midi, t, 0.48 * beat, accent, pan);
      });

      // Warm bass on beats 1, 2.5, 4
      playWarmRhodes(ctx, master, bar.bass, barStart, 1.2 * beat, 0.5);
      playWarmRhodes(ctx, master, bar.bass + 7, barStart + 2.5 * beat, 0.9 * beat, 0.36);

      // Four-on-the-floor light travel groove
      for (let b = 0; b < 4; b++) {
        playSoftKick(ctx, master, barStart + b * beat, b % 2 === 0 ? 0.28 : 0.2);
        playSoftHat(ctx, master, noiseBuf, barStart + (b + 0.5) * beat, 0.06, 0.055);
      }
    });

    const rendered = await ctx.startRendering();
    renderedPresetCache.set(presetId, rendered);
    return rendered;
  }

  // emotional-piano
  const bpm = 74;
  const beat = 60 / bpm;
  const bars = 4; // 16 beats (~12.97s seamless loop)
  const loopDuration = bars * 4 * beat;
  const ctx = new OfflineAudioContext(2, Math.ceil(loopDuration * SAMPLE_RATE), SAMPLE_RATE);

  const master = ctx.createGain();
  master.gain.value = 0.88;
  master.connect(ctx.destination);

  const reverb = ctx.createConvolver();
  reverb.buffer = createImpulseResponse(ctx, 2.4, 2.2);
  const wetGain = ctx.createGain();
  wetGain.gain.value = 0.38;
  reverb.connect(wetGain);
  wetGain.connect(master);

  const dryBus = ctx.createGain();
  dryBus.connect(master);
  dryBus.connect(reverb);

  // Dmaj7 -> A/C# -> Bm7 -> Gmaj7
  const barsData = [
    { left: [50, 57, 61], melody: [66, 69, 73, 69, 74, 73] }, // Dmaj7
    { left: [49, 57, 61], melody: [64, 69, 73, 69, 71, 69] }, // A/C#
    { left: [47, 54, 59], melody: [62, 66, 71, 66, 73, 71] }, // Bm7
    { left: [43, 50, 54], melody: [59, 66, 69, 66, 71, 66] }, // Gmaj7
  ];

  barsData.forEach((bar, barIdx) => {
    const barStart = barIdx * 4 * beat;
    // Left hand warm rolled harmony
    bar.left.forEach((midi, idx) => {
      playFeltPiano(ctx, dryBus, midi, barStart + idx * 0.08, 3.6 * beat, 0.45, -0.25);
    });
    // Right hand expressive arpeggio
    const offsets = [0.5, 1.0, 1.5, 2.0, 2.75, 3.25];
    bar.melody.forEach((midi, idx) => {
      const t = barStart + offsets[idx] * beat;
      playFeltPiano(ctx, dryBus, midi, t, 1.6 * beat, idx === 4 ? 0.62 : 0.48, 0.2);
    });
  });

  const rendered = await ctx.startRendering();
  renderedPresetCache.set(presetId, rendered);
  return rendered;
}

/** Decode user-uploaded MP3/M4A/WAV file into an AudioBuffer */
export async function decodeUploadedAudioFile(file: File): Promise<AudioBuffer> {
  const arrayBuffer = await file.arrayBuffer();
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    return await ctx.decodeAudioData(arrayBuffer);
  } finally {
    await ctx.close();
  }
}

export interface RenderedPcmAudio {
  sampleRate: number;
  numberOfChannels: number;
  length: number;
  left: Float32Array;
  right: Float32Array;
}

/**
 * Render exact-duration stereo PCM audio for MP4 export using pure deterministic Float32
 * looping, linear resampling, and smooth fade-in / fade-out.
 * Avoids iOS Safari nested OfflineAudioContext bugs that can produce silent buffers.
 */
export async function renderTimelinePcmAudio(
  preset: BgmPresetId,
  durationSec: number,
  volume: number,
  customBuffer?: AudioBuffer,
  targetSampleRate = SAMPLE_RATE
): Promise<RenderedPcmAudio | null> {
  if (preset === 'none' || durationSec <= 0 || volume <= 0.001) {
    return null;
  }

  let sourceBuffer: AudioBuffer | undefined;
  if (preset === 'custom') {
    sourceBuffer = customBuffer;
  } else {
    sourceBuffer = await getPresetAudioBuffer(preset);
  }

  if (!sourceBuffer || sourceBuffer.length === 0) return null;

  const srcRate = sourceBuffer.sampleRate;
  const srcLen = sourceBuffer.length;
  const srcL = sourceBuffer.getChannelData(0);
  const srcR = sourceBuffer.numberOfChannels > 1 ? sourceBuffer.getChannelData(1) : srcL;

  const totalFrames = Math.max(1, Math.ceil(durationSec * targetSampleRate));
  const left = new Float32Array(totalFrames);
  const right = new Float32Array(totalFrames);

  const safeVol = Math.max(0, Math.min(1, volume));
  const fadeInSamples = Math.max(1, Math.floor(Math.min(0.3, durationSec * 0.12) * targetSampleRate));
  const fadeOutSamples = Math.max(1, Math.floor(Math.min(1.0, durationSec * 0.22) * targetSampleRate));
  const fadeOutStart = Math.max(0, totalFrames - fadeOutSamples);
  const rateRatio = srcRate / targetSampleRate;

  for (let i = 0; i < totalFrames; i++) {
    // Seamless loop index in source buffer with linear interpolation
    const srcPos = (i * rateRatio) % srcLen;
    const idx0 = Math.floor(srcPos);
    const idx1 = (idx0 + 1) % srcLen;
    const frac = srcPos - idx0;

    let l = srcL[idx0] + (srcL[idx1] - srcL[idx0]) * frac;
    let r = srcR[idx0] + (srcR[idx1] - srcR[idx0]) * frac;

    let env = safeVol;
    if (i < fadeInSamples) {
      env *= i / fadeInSamples;
    } else if (i >= fadeOutStart) {
      env *= Math.max(0, (totalFrames - i) / fadeOutSamples);
    }

    left[i] = Math.max(-1, Math.min(1, l * env));
    right[i] = Math.max(-1, Math.min(1, r * env));
  }

  return {
    sampleRate: targetSampleRate,
    numberOfChannels: 2,
    length: totalFrames,
    left,
    right,
  };
}

/** Convert stereo Float32 PCM data to PCM 16-bit WAV Uint8Array */
export function pcmAudioToWavBytes(pcm: RenderedPcmAudio): Uint8Array {
  const numChannels = 2;
  const sampleRate = pcm.sampleRate;
  const numFrames = pcm.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;

  const out = new ArrayBuffer(44 + dataSize);
  const view = new DataView(out);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, pcm.left[i]));
    view.setInt16(offset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
    offset += 2;
    const r = Math.max(-1, Math.min(1, pcm.right[i]));
    view.setInt16(offset, r < 0 ? r * 0x8000 : r * 0x7fff, true);
    offset += 2;
  }

  return new Uint8Array(out);
}

/** Convert an AudioBuffer to PCM 16-bit WAV Uint8Array (for FFmpeg.wasm fallback) */
export function audioBufferToWavBytes(buffer: AudioBuffer): Uint8Array {
  const numChannels = Math.min(buffer.numberOfChannels, 2);
  const sampleRate = buffer.sampleRate;
  const numFrames = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;

  const out = new ArrayBuffer(44 + dataSize);
  const view = new DataView(out);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const left = buffer.getChannelData(0);
  const right = numChannels > 1 ? buffer.getChannelData(1) : left;

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    view.setInt16(offset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
    offset += 2;
    if (numChannels > 1) {
      const r = Math.max(-1, Math.min(1, right[i]));
      view.setInt16(offset, r < 0 ? r * 0x8000 : r * 0x7fff, true);
      offset += 2;
    }
  }

  return new Uint8Array(out);
}

/**
 * Return a cached WAV Blob URL for the requested BGM preset so live preview can
 * play via a native <audio> element (uses iOS Media Playback channel -> plays on
 * both AirPods and iPhone speaker even in Silent Mode).
 */
export async function getPresetAudioUrl(
  presetId: Exclude<BgmPresetId, 'custom' | 'none'>
): Promise<string> {
  const cached = renderedPresetUrlCache.get(presetId);
  if (cached) return cached;

  const buffer = await getPresetAudioBuffer(presetId);
  const wavBytes = audioBufferToWavBytes(buffer);
  const blob = new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  renderedPresetUrlCache.set(presetId, url);
  return url;
}

