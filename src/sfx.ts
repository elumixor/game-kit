/**
 * Tiny jsfxr-style synth on WebAudio: every sound is generated in code, so games ship no audio files.
 * A sound is one or more voices; each voice is an oscillator (or noise) with a pitch slide and an
 * attack/decay envelope.
 */

export type Wave = "sine" | "square" | "triangle" | "sawtooth" | "noise";

export interface Voice {
  wave: Wave;
  /** Start frequency in Hz (for noise: low-pass cutoff). */
  freq: number;
  /** End frequency in Hz; defaults to freq. */
  to?: number;
  attack?: number;
  decay: number;
  volume?: number;
  /** Seconds after play() this voice starts. */
  delay?: number;
}

export type Sound = Voice | readonly Voice[];

export class Sfx {
  #ctx?: AudioContext;
  #master?: GainNode;
  #noise?: AudioBuffer;
  #muted = false;
  #paused = false;
  volume = 0.5;
  /** Called whenever output goes silent (muted or ad pause) or comes back: lets music follow. */
  onSilence?: (silent: boolean) => void;

  get silent() {
    return this.#muted || this.#paused;
  }

  get muted() {
    return this.#muted;
  }

  setMuted(muted: boolean) {
    this.#muted = muted;
    this.#applyGain();
  }

  /** Silences output while an ad plays, independent of the player's mute choice. */
  setPaused(paused: boolean) {
    this.#paused = paused;
    this.#applyGain();
  }

  /** Call from a user gesture: browsers keep audio locked until one. */
  unlock() {
    const ctx = this.#context();
    if (ctx?.state === "suspended") void ctx.resume();
  }

  /** Plays a sound; `pitch` multiplies every frequency (for variation). */
  play(sound: Sound, pitch = 1) {
    const ctx = this.#context();
    if (!ctx || !this.#master || this.#muted || this.#paused || ctx.state !== "running") return;
    for (const voice of Array.isArray(sound) ? sound : [sound as Voice]) this.#voice(ctx, this.#master, voice, pitch);
  }

  #voice(ctx: AudioContext, out: AudioNode, v: Voice, pitch: number) {
    const t0 = ctx.currentTime + (v.delay ?? 0);
    const attack = v.attack ?? 0.005;
    const end = t0 + attack + v.decay;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(v.volume ?? 0.5, t0 + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
    gain.connect(out);

    const from = v.freq * pitch;
    const to = (v.to ?? v.freq) * pitch;
    let source: AudioScheduledSourceNode;
    if (v.wave === "noise") {
      const noise = ctx.createBufferSource();
      noise.buffer = this.#noiseBuffer(ctx);
      noise.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(from, t0);
      filter.frequency.exponentialRampToValueAtTime(Math.max(to, 20), end);
      noise.connect(filter).connect(gain);
      source = noise;
    } else {
      const osc = ctx.createOscillator();
      osc.type = v.wave;
      osc.frequency.setValueAtTime(from, t0);
      osc.frequency.exponentialRampToValueAtTime(Math.max(to, 20), end);
      osc.connect(gain);
      source = osc;
    }
    source.start(t0);
    source.stop(end + 0.02);
    source.onended = () => gain.disconnect();
  }

  #noiseBuffer(ctx: AudioContext) {
    if (!this.#noise) {
      this.#noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const data = this.#noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }
    return this.#noise;
  }

  #context() {
    if (this.#ctx) return this.#ctx;
    const Ctor = globalThis.AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return undefined;
    this.#ctx = new Ctor();
    this.#master = this.#ctx.createGain();
    this.#master.connect(this.#ctx.destination);
    this.#applyGain();
    return this.#ctx;
  }

  #applyGain() {
    if (this.#master) this.#master.gain.value = this.silent ? 0 : this.volume;
    this.onSilence?.(this.silent);
  }
}
