// Synthesized zero-dependency Web Audio utility for message, walkie-talkie, and Messenger-style call ringtones + vibration

class LocalSoundEngine {
  private ctx: AudioContext | null = null;
  private ringTimer: number | null = null;
  private ringbackTimer: number | null = null;
  private activeNodes: Set<AudioNode> = new Set();
  private activeOscillators: Set<OscillatorNode> = new Set();
  private isRingingIncoming = false;
  private isRingingOut = false;
  private hasVibrated = false;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /**
   * Call on first user gesture so Android WebView / mobile browsers allow
   * instant ringtone playback when an incoming call arrives.
   */
  public unlock(): void {
    this.ensureContext();
  }

  private trackNode<T extends AudioNode>(node: T): T {
    this.activeNodes.add(node);
    return node;
  }

  private scheduleNote(
    ctx: AudioContext,
    freq: number,
    startTime: number,
    duration: number,
    peakGain: number,
    type: OscillatorType = 'sine',
    withHarmonic = false
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    this.activeOscillators.add(osc);
    this.trackNode(gain);

    osc.onended = () => {
      this.activeOscillators.delete(osc);
      this.activeNodes.delete(gain);
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {
        // Ignore already disconnected nodes
      }
    };

    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);

    if (withHarmonic) {
      const overtone = ctx.createOscillator();
      const overtoneGain = ctx.createGain();
      overtone.type = 'triangle';
      overtone.frequency.setValueAtTime(freq * 2, startTime);
      overtoneGain.gain.setValueAtTime(0.0001, startTime);
      overtoneGain.gain.linearRampToValueAtTime(peakGain * 0.22, startTime + 0.01);
      overtoneGain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration * 0.7);
      overtone.connect(overtoneGain);
      overtoneGain.connect(ctx.destination);

      this.activeOscillators.add(overtone);
      this.trackNode(overtoneGain);

      overtone.onended = () => {
        this.activeOscillators.delete(overtone);
        this.activeNodes.delete(overtoneGain);
        try {
          overtone.disconnect();
          overtoneGain.disconnect();
        } catch {
          // Ignore
        }
      };

      overtone.start(startTime);
      overtone.stop(startTime + duration * 0.72 + 0.02);
    }
  }

  private triggerVibration(pattern: number | number[]): void {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(pattern);
      }
    } catch {
      // Vibration unavailable or blocked
    }
  }

  /**
   * Plays a Messenger-style melodic bell/marimba ringtone loop + phone vibration
   * until stopCallTones() is called.
   */
  public startIncomingRingtone(): void {
    if (this.isRingingIncoming) return;
    this.stopCallTones();
    this.isRingingIncoming = true;

    const playCycle = () => {
      if (!this.isRingingIncoming) return;
      const ctx = this.ensureContext();
      // Sync rhythmic vibration pulse with each ring phrase
      this.hasVibrated = true;
      this.triggerVibration([360, 180, 360, 140, 220]);

      if (!ctx) return;
      const t = ctx.currentTime + 0.03;

      // Bright Messenger-inspired marimba arpeggio (Eb5 -> G5 -> Bb5 -> Eb6, then G5 -> Bb5 -> C6)
      const phrase: Array<{ f: number; at: number; dur: number; vol: number }> = [
        { f: 622.25, at: 0.0, dur: 0.22, vol: 0.16 }, // Eb5
        { f: 783.99, at: 0.14, dur: 0.22, vol: 0.17 }, // G5
        { f: 932.33, at: 0.28, dur: 0.24, vol: 0.18 }, // Bb5
        { f: 1244.51, at: 0.42, dur: 0.42, vol: 0.19 }, // Eb6
        { f: 932.33, at: 0.62, dur: 0.24, vol: 0.15 }, // Bb5
        { f: 1046.5, at: 0.76, dur: 0.44, vol: 0.18 }, // C6
        // Soft second echo motif
        { f: 622.25, at: 1.24, dur: 0.2, vol: 0.14 },
        { f: 783.99, at: 1.38, dur: 0.2, vol: 0.15 },
        { f: 932.33, at: 1.52, dur: 0.22, vol: 0.16 },
        { f: 1244.51, at: 1.66, dur: 0.45, vol: 0.17 },
      ];

      for (const note of phrase) {
        this.scheduleNote(ctx, note.f, t + note.at, note.dur, note.vol, 'sine', true);
      }
    };

    playCycle();
    this.ringTimer = window.setInterval(playCycle, 2750);
  }

  /**
   * Subtle outgoing call ringback pulse while waiting for remote peer to answer.
   */
  public startOutgoingRingback(): void {
    if (this.isRingingOut) return;
    this.stopCallTones();
    this.isRingingOut = true;

    const playPulse = () => {
      if (!this.isRingingOut) return;
      const ctx = this.ensureContext();
      if (!ctx) return;
      const t = ctx.currentTime + 0.03;
      this.scheduleNote(ctx, 440, t, 0.95, 0.045, 'sine', false);
      this.scheduleNote(ctx, 480, t, 0.95, 0.035, 'sine', false);
    };

    playPulse();
    this.ringbackTimer = window.setInterval(playPulse, 3000);
  }

  /**
   * Immediately stops any active incoming ringtone, outgoing ringback, and phone vibration.
   */
  public stopCallTones(): void {
    this.isRingingIncoming = false;
    this.isRingingOut = false;

    if (this.ringTimer !== null) {
      window.clearInterval(this.ringTimer);
      this.ringTimer = null;
    }
    if (this.ringbackTimer !== null) {
      window.clearInterval(this.ringbackTimer);
      this.ringbackTimer = null;
    }

    this.activeOscillators.forEach((osc) => {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // Ignore already stopped oscillators
      }
    });
    this.activeOscillators.clear();

    this.activeNodes.forEach((node) => {
      try {
        node.disconnect();
      } catch {
        // Ignore
      }
    });
    this.activeNodes.clear();

    if (this.hasVibrated) {
      this.hasVibrated = false;
      this.triggerVibration(0);
    }
  }

  public playMessageSent(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(580, now);
    osc.frequency.exponentialRampToValueAtTime(840, now + 0.065);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.05, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  public playMessageReceived(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.setValueAtTime(880, now + 0.06);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.055, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.16);
  }

  public playPttStart(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.setValueAtTime(1174, now + 0.045);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.07, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  public playPttEnd(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1046, now);
    osc.frequency.setValueAtTime(740, now + 0.05);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.065, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.14);
  }

  /** Pleasant rising 3-note chime when someone starts a group call */
  public playGroupCallInvite(): void {
    const ctx = this.ensureContext();
    this.triggerVibration([140, 80, 140]);
    if (!ctx) return;
    const t = ctx.currentTime + 0.02;
    this.scheduleNote(ctx, 587.33, t, 0.18, 0.12, 'sine', true); // D5
    this.scheduleNote(ctx, 739.99, t + 0.11, 0.2, 0.13, 'sine', true); // F#5
    this.scheduleNote(ctx, 880.0, t + 0.22, 0.34, 0.14, 'sine', true); // A5
  }

  /** Subtle confirmation chime when joining a group call */
  public playGroupCallJoin(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime + 0.01;
    this.scheduleNote(ctx, 523.25, t, 0.12, 0.08, 'sine', false); // C5
    this.scheduleNote(ctx, 783.99, t + 0.08, 0.18, 0.09, 'sine', false); // G5
  }

  /** Soft descending chime when exiting a group call */
  public playGroupCallLeave(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime + 0.01;
    this.scheduleNote(ctx, 659.25, t, 0.11, 0.075, 'sine', false); // E5
    this.scheduleNote(ctx, 440.0, t + 0.08, 0.18, 0.07, 'sine', false); // A4
  }
}

export const soundEngine = new LocalSoundEngine();
