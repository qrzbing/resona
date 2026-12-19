/**
 * Lightweight zero-dependency Web Audio woodblock metronome / count-in clicker.
 * Works identically across all SoundFonts (including piano-only musescore-piano.sf3
 * which intentionally omits GM percussion Bank 128) and while MIDI Out drives an
 * external digital piano.
 */
export class MetronomeClicker {
  private ctx: AudioContext | null = null;
  private volume = 0.85;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });
    }
    return this.ctx;
  }

  unlock(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        // ignore until next gesture
      });
    }
  }

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
  }

  /**
   * Plays a crisp woodblock metronome tick.
   * @param accent true for beat 1 (downbeat), false for beats 2/3/4
   * @param isCountIn slightly brighter emphasis during count-in bar
   */
  playClick(accent: boolean, isCountIn = false): void {
    if (this.volume <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    const now = ctx.currentTime;
    const baseGain = this.volume * (accent ? 0.42 : 0.24) * (isCountIn ? 1.08 : 1);

    // Primary resonant woodblock body
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    const startFreq = accent ? 1480 : 1020;
    const endFreq = accent ? 1120 : 780;
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(endFreq, now + 0.022);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(baseGain, now + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + (accent ? 0.052 : 0.038));

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.06);

    // Crisp woody attack transient
    const clickOsc = ctx.createOscillator();
    const clickGain = ctx.createGain();
    clickOsc.type = 'sine';
    clickOsc.frequency.setValueAtTime(accent ? 2960 : 2100, now);
    clickGain.gain.setValueAtTime(0.0001, now);
    clickGain.gain.linearRampToValueAtTime(baseGain * 0.45, now + 0.001);
    clickGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.012);

    clickOsc.connect(clickGain);
    clickGain.connect(ctx.destination);
    clickOsc.start(now);
    clickOsc.stop(now + 0.018);
  }

  dispose(): void {
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
