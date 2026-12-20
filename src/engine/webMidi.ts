import * as alphaTab from '@coderline/alphatab';
import type { MidiRecordEventType } from '../recordingTypes';
import type { MidiSustainMode } from '../types';
import { ALPHATAB_METRONOME_CHANNEL, PERCUSSION_CHANNEL } from './handAudio';

export interface MidiPortInfo {
  id: string;
  name: string;
  manufacturer: string;
  state: 'connected' | 'disconnected';
  isRolandSuperNatural: boolean;
}

export interface MidiSnapshot {
  supported: boolean;
  secureContext: boolean;
  status: 'idle' | 'requesting' | 'ready' | 'denied' | 'unsupported' | 'error';
  errorMessage: string | null;
  outputs: MidiPortInfo[];
  inputs: MidiPortInfo[];
}

export interface MidiOutputConfig {
  enabled: boolean;
  deviceId: string | null;
  channel: number; // 1..16
  velocityScale: number; // 0.3..1.2
  sustainMode: MidiSustainMode;
  mutedSourceChannels: number[];
  metronomeChannel?: number;
}

export interface MidiInputConfig {
  enabled: boolean;
  deviceId: string | null; // null = listen to all connected inputs
}

export interface RawMidiInputEvent {
  timeStamp: number; // DOMHighResTimeStamp (event.timeStamp aligned to performance.now())
  type: MidiRecordEventType;
  ch: number; // 0..15
  d1: number;
  d2: number;
  portName: string;
}

export interface MidiInputCallbacks {
  onNoteOn: (midi: number, velocity: number, portName: string) => void;
  onNoteOff: (midi: number, portName: string) => void;
  onSustainChange: (pressed: boolean, value: number, portName: string) => void;
  onRawMidiEvent?: (event: RawMidiInputEvent) => void;
}

const ROLAND_SUPERNATURAL_RE =
  /roland|\bfp[- ]?(10|30|30x|60|60x|90|90x|e50)\b|\b(rp|hp|lx|gp|rd|f701|dp603)[- ]?\d*/i;

const VIRTUAL_LOOPBACK_RE =
  /midi\s*through|through\s*port|microsoft\s+gs\s+wavetable|virtual\s+raw\s*midi|loopback/i;

const REPLAY_SOURCE_CHANNEL = 96;

export function isWebMidiSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof (navigator as Navigator & { requestMIDIAccess?: unknown }).requestMIDIAccess ===
      'function'
  );
}

export function isMidiSecureContext(): boolean {
  return typeof window === 'undefined' ? true : Boolean(window.isSecureContext);
}

export function isRolandSuperNaturalDevice(name: string, manufacturer = ''): boolean {
  return ROLAND_SUPERNATURAL_RE.test(`${manufacturer} ${name}`);
}

export function isVirtualLoopbackPort(name: string): boolean {
  return VIRTUAL_LOOPBACK_RE.test(name);
}

export function pickPreferredOutputPort(outputs: MidiPortInfo[]): MidiPortInfo | null {
  if (outputs.length === 0) return null;
  const roland = outputs.find((o) => o.isRolandSuperNatural && !isVirtualLoopbackPort(o.name));
  if (roland) return roland;
  const realHardware = outputs.find((o) => !isVirtualLoopbackPort(o.name));
  if (realHardware) return realHardware;
  return outputs[0];
}

export function getRecommendedMidiChannel(name: string, manufacturer = ''): number {
  return isRolandSuperNaturalDevice(name, manufacturer) ? 4 : 1;
}

function clampMidiByte(v: number): number {
  return Math.max(0, Math.min(127, Math.round(v)));
}

function toPortInfo(port: MIDIPort): MidiPortInfo {
  const name = (port.name || '').trim() || 'MIDI 设备';
  const manufacturer = (port.manufacturer || '').trim();
  return {
    id: port.id,
    name,
    manufacturer,
    state: port.state === 'connected' ? 'connected' : 'disconnected',
    isRolandSuperNatural: isRolandSuperNaturalDevice(name, manufacturer),
  };
}

/**
 * Web MIDI controller handling hot-plug device discovery, targeted zero-stuck-note
 * MIDI Out routing (with Roland FP-30X Channel 4 SuperNATURAL support and pedal
 * conflict protection), and real-time MIDI In note/pedal parsing.
 */
export class WebMidiController {
  private access: MIDIAccess | null = null;
  private status: MidiSnapshot['status'] = isWebMidiSupported() ? 'idle' : 'unsupported';
  private errorMessage: string | null = null;
  private listeners = new Set<(snap: MidiSnapshot) => void>();

  private outConfig: MidiOutputConfig = {
    enabled: false,
    deviceId: null,
    channel: 1,
    velocityScale: 0.85,
    sustainMode: 'note-extend',
    mutedSourceChannels: [],
    metronomeChannel: ALPHATAB_METRONOME_CHANNEL,
  };
  private mutedChannelSet = new Set<number>();

  private inConfig: MidiInputConfig = {
    enabled: true,
    deviceId: null,
  };

  private inputCallbacks: MidiInputCallbacks = {
    onNoteOn: () => {},
    onNoteOff: () => {},
    onSustainChange: () => {},
  };

  // Track active MIDI Out notes by source channel + pitch so stopping playback or muting
  // one hand sends targeted NoteOff ONLY for notes we triggered (never killing keys the
  // pianist is physically holding on Channel 4 of a Roland FP-30X!).
  private activeSourceNotes = new Map<string, { outChannelIdx: number; pitch: number; srcChannel: number }>();
  private outPitchRefCount = new Map<string, number>();
  private sentSustainChannels = new Set<number>();
  private replaySustainChannels = new Set<number>();
  private auditionTimers = new Set<number>();
  private attachedInputIds = new Set<string>();

  getSnapshot(): MidiSnapshot {
    const outputs: MidiPortInfo[] = [];
    const inputs: MidiPortInfo[] = [];
    if (this.access) {
      for (const out of this.access.outputs.values()) {
        if (out.state === 'connected') outputs.push(toPortInfo(out));
      }
      for (const inp of this.access.inputs.values()) {
        if (inp.state === 'connected') inputs.push(toPortInfo(inp));
      }
    }
    return {
      supported: isWebMidiSupported(),
      secureContext: isMidiSecureContext(),
      status: this.status,
      errorMessage: this.errorMessage,
      outputs,
      inputs,
    };
  }

  subscribe(listener: (snap: MidiSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const l of this.listeners) {
      l(snap);
    }
  }

  setInputCallbacks(callbacks: MidiInputCallbacks): void {
    this.inputCallbacks = callbacks;
  }

  async connect(): Promise<MidiSnapshot> {
    if (!isMidiSecureContext()) {
      this.status = 'unsupported';
      this.errorMessage = 'Web MIDI 需要 HTTPS 或 localhost 安全上下文才能访问 USB 设备';
      this.emit();
      return this.getSnapshot();
    }
    if (!isWebMidiSupported()) {
      this.status = 'unsupported';
      this.errorMessage = '当前浏览器不支持 Web MIDI API';
      this.emit();
      return this.getSnapshot();
    }
    if (this.access) {
      this.rebindInputs();
      this.status = 'ready';
      this.errorMessage = null;
      this.emit();
      return this.getSnapshot();
    }

    this.status = 'requesting';
    this.errorMessage = null;
    this.emit();

    try {
      const access = await navigator.requestMIDIAccess({ sysex: false });
      this.access = access;
      access.onstatechange = () => {
        this.rebindInputs();
        this.emit();
      };
      this.status = 'ready';
      this.errorMessage = null;
      this.rebindInputs();
      this.emit();
      return this.getSnapshot();
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'SecurityError' || name === 'NotAllowedError') {
        this.status = 'denied';
        this.errorMessage = '浏览器未授予 MIDI 设备访问权限，请在地址栏权限设置中允许 MIDI';
      } else {
        this.status = 'error';
        this.errorMessage = err instanceof Error ? err.message : '无法初始化 MIDI 设备';
      }
      this.emit();
      return this.getSnapshot();
    }
  }

  setOutputConfig(next: MidiOutputConfig): void {
    const prev = this.outConfig;
    const prevMuted = this.mutedChannelSet;
    const nextMuted = new Set<number>(next.mutedSourceChannels);

    const channelOrDeviceChanged =
      prev.deviceId !== next.deviceId || prev.channel !== next.channel || (prev.enabled && !next.enabled);

    if (channelOrDeviceChanged) {
      if (prev.deviceId !== next.deviceId || prev.channel !== next.channel) {
        this.releaseReplayNotes(true);
      }
      this.releaseAllTrackedNotes();
    } else if (prev.enabled && next.enabled) {
      // Mid-playback track/hand mute toggled: immediately release sustaining notes of newly muted channels
      const newlyMuted: number[] = [];
      for (const ch of nextMuted) {
        if (!prevMuted.has(ch)) newlyMuted.push(ch);
      }
      if (newlyMuted.length > 0) {
        this.releaseSourceChannels(newlyMuted);
      }
      if (prev.sustainMode === 'cc64' && next.sustainMode === 'note-extend') {
        this.releaseTrackedSustain();
      }
    }

    this.outConfig = { ...next };
    this.mutedChannelSet = nextMuted;
  }

  setInputConfig(next: MidiInputConfig): void {
    this.inConfig = { ...next };
    this.rebindInputs();
  }

  private getActiveOutputPort(ignoreEnabled = false): MIDIOutput | null {
    if (!this.access || (!ignoreEnabled && !this.outConfig.enabled)) return null;
    const connected: MIDIOutput[] = [];
    for (const out of this.access.outputs.values()) {
      if (out.state === 'connected') connected.push(out);
    }
    if (connected.length === 0) return null;
    if (this.outConfig.deviceId) {
      const exact = connected.find((o) => o.id === this.outConfig.deviceId);
      if (exact) return exact;
    }
    const preferred =
      connected.find((o) => isRolandSuperNaturalDevice(o.name || '', o.manufacturer || '')) ??
      connected.find((o) => !isVirtualLoopbackPort(o.name || '')) ??
      connected[0];
    return preferred ?? null;
  }

  isOutputActive(): boolean {
    return this.getActiveOutputPort() !== null;
  }

  hasConnectedOutput(): boolean {
    return this.getActiveOutputPort(true) !== null;
  }

  getPreferredOutputName(): string | null {
    const port = this.getActiveOutputPort(true);
    if (!port) return null;
    return (port.name || '').trim() || 'MIDI 设备';
  }

  private getOutChannelIndex(): number {
    return Math.max(0, Math.min(15, Math.round(this.outConfig.channel) - 1));
  }

  private sendRaw(port: MIDIOutput, message: number[]): void {
    try {
      port.send(message);
    } catch {
      // Ignore transient disconnect errors; statechange cleans up
    }
  }

  private sendTrackedNoteOn(
    port: MIDIOutput,
    srcChannel: number,
    outChannelIdx: number,
    pitch: number,
    velocity: number,
  ): void {
    const p = clampMidiByte(pitch);
    const v = Math.max(1, clampMidiByte(velocity));
    const srcKey = `${srcChannel}:${p}`;
    const refKey = `${outChannelIdx}:${p}`;

    if (this.activeSourceNotes.has(srcKey)) {
      // Re-striking the same note on the same source channel: crisp NoteOff before NoteOn
      this.sendRaw(port, [0x80 | outChannelIdx, p, 0]);
    } else {
      this.activeSourceNotes.set(srcKey, { outChannelIdx, pitch: p, srcChannel });
      this.outPitchRefCount.set(refKey, (this.outPitchRefCount.get(refKey) ?? 0) + 1);
    }

    this.sendRaw(port, [0x90 | outChannelIdx, p, v]);
  }

  private sendTrackedNoteOff(
    port: MIDIOutput,
    srcChannel: number,
    pitch: number,
  ): void {
    const p = clampMidiByte(pitch);
    const srcKey = `${srcChannel}:${p}`;
    const entry = this.activeSourceNotes.get(srcKey);
    if (!entry) return;

    this.activeSourceNotes.delete(srcKey);
    const refKey = `${entry.outChannelIdx}:${p}`;
    const nextCount = (this.outPitchRefCount.get(refKey) ?? 1) - 1;
    if (nextCount <= 0) {
      this.outPitchRefCount.delete(refKey);
      this.sendRaw(port, [0x80 | entry.outChannelIdx, p, 0]);
    } else {
      this.outPitchRefCount.set(refKey, nextCount);
    }
  }

  private isSourceChannelIgnored(srcChannel: number, outChannelIdx: number): boolean {
    const metroCh = this.outConfig.metronomeChannel ?? ALPHATAB_METRONOME_CHANNEL;
    if (srcChannel === metroCh || srcChannel === ALPHATAB_METRONOME_CHANNEL) return true;
    // Never forward GM percussion drum keys onto a melodic digital piano channel
    if (srcChannel === PERCUSSION_CHANNEL && outChannelIdx !== PERCUSSION_CHANNEL) return true;
    return false;
  }

  private isSourceChannelMuted(srcChannel: number): boolean {
    return this.mutedChannelSet.has(srcChannel);
  }

  /**
   * Processes chronological alphaTab MIDI events during playback and forwards
   * unmuted track/hand events to the connected external digital piano / MIDI Output.
   */
  handlePlaybackMidiEvents(events: alphaTab.midi.MidiEvent[]): void {
    const port = this.getActiveOutputPort();
    if (!port || events.length === 0) return;

    const outChannelIdx = this.getOutChannelIndex();
    const velScale = Math.max(0.25, Math.min(1.3, this.outConfig.velocityScale));
    const allowCc64 = this.outConfig.sustainMode === 'cc64';

    const NOTE_ON = alphaTab.midi.MidiEventType.NoteOn;
    const NOTE_OFF = alphaTab.midi.MidiEventType.NoteOff;
    const CC = alphaTab.midi.MidiEventType.ControlChange;

    // Deduplicate identical CC64 events emitted across channels in the same tick batch
    let lastCc64Val: number | null = null;

    for (const ev of events) {
      if (ev.type === NOTE_ON) {
        const noteEv = ev as alphaTab.midi.NoteOnEvent;
        if (this.isSourceChannelIgnored(noteEv.channel, outChannelIdx)) continue;
        if (this.isSourceChannelMuted(noteEv.channel)) continue;
        if (noteEv.noteVelocity <= 0) {
          this.sendTrackedNoteOff(port, noteEv.channel, noteEv.noteKey);
        } else {
          const scaledVel = Math.max(1, Math.min(127, Math.round(noteEv.noteVelocity * velScale)));
          this.sendTrackedNoteOn(port, noteEv.channel, outChannelIdx, noteEv.noteKey, scaledVel);
        }
      } else if (ev.type === NOTE_OFF) {
        const noteEv = ev as alphaTab.midi.NoteOffEvent;
        if (this.isSourceChannelIgnored(noteEv.channel, outChannelIdx)) continue;
        this.sendTrackedNoteOff(port, noteEv.channel, noteEv.noteKey);
      } else if (ev.type === CC && allowCc64) {
        const ccEv = ev as alphaTab.midi.ControlChangeEvent;
        if (this.isSourceChannelIgnored(ccEv.channel, outChannelIdx)) continue;
        if (ccEv.controller !== 64) continue;
        if (this.isSourceChannelMuted(ccEv.channel)) continue;
        const val = clampMidiByte(ccEv.value);
        if (lastCc64Val === val) continue;
        lastCc64Val = val;
        this.sendRaw(port, [0xb0 | outChannelIdx, 64, val]);
        if (val >= 64) {
          this.sentSustainChannels.add(outChannelIdx);
        } else {
          this.sentSustainChannels.delete(outChannelIdx);
        }
      }
    }
  }

  /** Direct real-time note trigger (used for virtual keyboard -> digital piano) */
  sendLiveNoteOn(pitch: number, velocity01 = 0.85): boolean {
    const port = this.getActiveOutputPort();
    if (!port) return false;
    const outChannelIdx = this.getOutChannelIndex();
    const vel = Math.max(1, Math.min(127, Math.round(velocity01 * 127)));
    this.sendTrackedNoteOn(port, 99, outChannelIdx, pitch, vel);
    return true;
  }

  sendLiveNoteOff(pitch: number): boolean {
    const port = this.getActiveOutputPort();
    if (!port) return false;
    this.sendTrackedNoteOff(port, 99, pitch);
    return true;
  }

  sendLiveSustain(enabled: boolean): boolean {
    const port = this.getActiveOutputPort();
    if (!port) return false;
    const outChannelIdx = this.getOutChannelIndex();
    const val = enabled ? 127 : 0;
    this.sendRaw(port, [0xb0 | outChannelIdx, 64, val]);
    if (enabled) this.sentSustainChannels.add(outChannelIdx);
    else this.sentSustainChannels.delete(outChannelIdx);
    return true;
  }

  /**
   * 1:1 Take Replay MIDI Out helpers: forward raw recorded dynamics (1..127, no velocityScale
   * attenuation) and full CC fidelity (including half-damper CC64) using dedicated srcChannel=96
   * so targeted stop never interferes with keys physically held on the digital piano.
   */
  sendReplayNoteOn(pitch: number, rawVelocity127: number, forceConnectedPort = false): boolean {
    const port = this.getActiveOutputPort(forceConnectedPort);
    if (!port) return false;
    const outChannelIdx = this.getOutChannelIndex();
    const vel = Math.max(1, clampMidiByte(rawVelocity127));
    this.sendTrackedNoteOn(port, REPLAY_SOURCE_CHANNEL, outChannelIdx, pitch, vel);
    return true;
  }

  sendReplayNoteOff(pitch: number, forceConnectedPort = false): boolean {
    const port = this.getActiveOutputPort(forceConnectedPort);
    if (!port) return false;
    this.sendTrackedNoteOff(port, REPLAY_SOURCE_CHANNEL, pitch);
    return true;
  }

  sendReplayCC(controller: number, value: number, forceConnectedPort = false): boolean {
    const port = this.getActiveOutputPort(forceConnectedPort);
    if (!port) return false;
    const outChannelIdx = this.getOutChannelIndex();
    const ctrl = clampMidiByte(controller);
    const val = clampMidiByte(value);
    this.sendRaw(port, [0xb0 | outChannelIdx, ctrl, val]);
    if (ctrl === 64) {
      if (val > 0) {
        this.sentSustainChannels.add(outChannelIdx);
        this.replaySustainChannels.add(outChannelIdx);
      } else {
        this.sentSustainChannels.delete(outChannelIdx);
        this.replaySustainChannels.delete(outChannelIdx);
      }
    }
    return true;
  }

  releaseReplayNotes(forceConnectedPort = false): void {
    const port = this.getActiveOutputPort(forceConnectedPort);
    const toRelease: Array<{ outChannelIdx: number; pitch: number }> = [];
    for (const entry of this.activeSourceNotes.values()) {
      if (entry.srcChannel === REPLAY_SOURCE_CHANNEL) {
        toRelease.push({ outChannelIdx: entry.outChannelIdx, pitch: entry.pitch });
      }
    }
    if (port) {
      for (const item of toRelease) {
        this.sendTrackedNoteOff(port, REPLAY_SOURCE_CHANNEL, item.pitch);
      }
    } else {
      for (const item of toRelease) {
        this.activeSourceNotes.delete(`${REPLAY_SOURCE_CHANNEL}:${item.pitch}`);
        const refKey = `${item.outChannelIdx}:${item.pitch}`;
        const nextCount = (this.outPitchRefCount.get(refKey) ?? 1) - 1;
        if (nextCount <= 0) {
          this.outPitchRefCount.delete(refKey);
        } else {
          this.outPitchRefCount.set(refKey, nextCount);
        }
      }
    }

    if (this.replaySustainChannels.size > 0) {
      for (const ch of this.replaySustainChannels) {
        if (port) {
          this.sendRaw(port, [0xb0 | ch, 64, 0]);
        }
        this.sentSustainChannels.delete(ch);
      }
      this.replaySustainChannels.clear();
    }
  }

  /** Audition a chord immediately on the connected digital piano (staff tap / step) */
  auditionPitches(midis: number[], durationMs = 520, velocity = 88): boolean {
    const port = this.getActiveOutputPort();
    if (!port || midis.length === 0) return false;
    const outChannelIdx = this.getOutChannelIndex();
    const vel = Math.max(1, Math.min(127, Math.round(velocity * this.outConfig.velocityScale)));
    const unique = Array.from(new Set(midis.filter((m) => Number.isFinite(m) && m >= 21 && m <= 108)));
    if (unique.length === 0) return false;

    this.clearAuditionTimers();
    this.releaseSourceChannels([98]);

    for (const p of unique) {
      this.sendTrackedNoteOn(port, 98, outChannelIdx, p, vel);
    }

    const timer = window.setTimeout(() => {
      this.auditionTimers.delete(timer);
      const currentPort = this.getActiveOutputPort();
      if (!currentPort) return;
      for (const p of unique) {
        this.sendTrackedNoteOff(currentPort, 98, p);
      }
    }, Math.max(120, durationMs));
    this.auditionTimers.add(timer);
    return true;
  }

  /** Gentle C-major rolling test chord to verify Roland FP-30X tone & channel */
  playTestArpeggio(): boolean {
    const port = this.getActiveOutputPort(true);
    if (!port) return false;
    this.clearAuditionTimers();
    const outChannelIdx = this.getOutChannelIndex();
    const vel = Math.max(1, Math.min(127, Math.round(92 * this.outConfig.velocityScale)));
    const notes = [48, 55, 60, 64, 67, 72]; // C3 G3 C4 E4 G4 C5
    notes.forEach((pitch, idx) => {
      const onTimer = window.setTimeout(() => {
        this.auditionTimers.delete(onTimer);
        const p = this.getActiveOutputPort(true);
        if (!p) return;
        this.sendTrackedNoteOn(p, 97, outChannelIdx, pitch, vel);
      }, idx * 85);
      this.auditionTimers.add(onTimer);

      const offTimer = window.setTimeout(() => {
        this.auditionTimers.delete(offTimer);
        const p = this.getActiveOutputPort(true);
        if (!p) return;
        this.sendTrackedNoteOff(p, 97, pitch);
      }, idx * 85 + 900);
      this.auditionTimers.add(offTimer);
    });
    return true;
  }

  private clearAuditionTimers(): void {
    for (const t of this.auditionTimers) {
      window.clearTimeout(t);
    }
    this.auditionTimers.clear();
  }

  releaseSourceChannels(channels: readonly number[]): void {
    const port = this.getActiveOutputPort();
    const targetSet = new Set(channels);
    const toRelease: Array<{ srcChannel: number; pitch: number }> = [];
    for (const entry of this.activeSourceNotes.values()) {
      if (targetSet.has(entry.srcChannel)) {
        toRelease.push({ srcChannel: entry.srcChannel, pitch: entry.pitch });
      }
    }
    if (!port) {
      for (const item of toRelease) {
        this.activeSourceNotes.delete(`${item.srcChannel}:${item.pitch}`);
      }
      return;
    }
    for (const item of toRelease) {
      this.sendTrackedNoteOff(port, item.srcChannel, item.pitch);
    }
  }

  private releaseTrackedSustain(): void {
    const port = this.getActiveOutputPort();
    if (port) {
      for (const ch of this.sentSustainChannels) {
        this.sendRaw(port, [0xb0 | ch, 64, 0]);
      }
    }
    this.sentSustainChannels.clear();
    this.replaySustainChannels.clear();
  }

  /**
   * Targeted stop: releases ONLY the notes (and CC64 sustain if sent) that PianoBoard
   * itself triggered — leaving the pianist's physically held keys untouched.
   */
  releaseAllTrackedNotes(): void {
    this.clearAuditionTimers();
    const port = this.getActiveOutputPort();
    if (port) {
      for (const key of this.outPitchRefCount.keys()) {
        const [chStr, pitchStr] = key.split(':');
        this.sendRaw(port, [0x80 | Number(chStr), Number(pitchStr), 0]);
      }
    }
    this.activeSourceNotes.clear();
    this.outPitchRefCount.clear();
    this.releaseTrackedSustain();
  }

  /** Hard MIDI Panic (CC64=0 + CC123 All Notes Off) on active output port */
  sendPanic(): void {
    this.releaseAllTrackedNotes();
    const port = this.getActiveOutputPort(true);
    if (!port) return;
    const ch = this.getOutChannelIndex();
    this.sendRaw(port, [0xb0 | ch, 64, 0]);
    this.sendRaw(port, [0xb0 | ch, 123, 0]);
  }

  private rebindInputs(): void {
    if (!this.access) return;

    // Detach previous listeners cleanly
    for (const inp of this.access.inputs.values()) {
      if (this.attachedInputIds.has(inp.id)) {
        inp.onmidimessage = null;
      }
    }
    this.attachedInputIds.clear();

    if (!this.inConfig.enabled) return;

    for (const inp of this.access.inputs.values()) {
      if (inp.state !== 'connected') continue;
      const portName = (inp.name || '').trim() || 'MIDI 键盘';
      if (this.inConfig.deviceId) {
        if (inp.id !== this.inConfig.deviceId) continue;
      } else if (isVirtualLoopbackPort(portName)) {
        // When listening to "all inputs", skip Linux ALSA Midi Through / loopback ports
        continue;
      }

      inp.onmidimessage = (event: MIDIMessageEvent) => {
        const data = event.data;
        if (!data || data.length < 2) return;
        const status = data[0];
        if (status >= 0xf0) return; // ignore Active Sensing (0xFE), Clock (0xF8), SysEx

        const now = performance.now();
        const rawTs = typeof event.timeStamp === 'number' && event.timeStamp > 0 ? event.timeStamp : now;
        const ts = Math.abs(rawTs - now) <= 5000 ? rawTs : now;

        const ch = status & 0x0f;
        const cmd = status & 0xf0;
        const d1 = data[1] ?? 0;
        const d2 = data[2] ?? 0;

        if (cmd === 0x90) {
          if (d2 > 0) {
            this.inputCallbacks.onNoteOn(d1, d2 / 127, portName);
            this.inputCallbacks.onRawMidiEvent?.({
              timeStamp: ts,
              type: 'noteOn',
              ch,
              d1,
              d2,
              portName,
            });
          } else {
            this.inputCallbacks.onNoteOff(d1, portName);
            this.inputCallbacks.onRawMidiEvent?.({
              timeStamp: ts,
              type: 'noteOff',
              ch,
              d1,
              d2: 0,
              portName,
            });
          }
        } else if (cmd === 0x80) {
          this.inputCallbacks.onNoteOff(d1, portName);
          this.inputCallbacks.onRawMidiEvent?.({
            timeStamp: ts,
            type: 'noteOff',
            ch,
            d1,
            d2,
            portName,
          });
        } else if (cmd === 0xb0) {
          if (d1 === 64) {
            this.inputCallbacks.onSustainChange(d2 >= 64, d2, portName);
          }
          this.inputCallbacks.onRawMidiEvent?.({
            timeStamp: ts,
            type: 'cc',
            ch,
            d1,
            d2,
            portName,
          });
        } else if (cmd === 0xe0) {
          this.inputCallbacks.onRawMidiEvent?.({
            timeStamp: ts,
            type: 'pitchBend',
            ch,
            d1,
            d2,
            portName,
          });
        } else if (cmd === 0xd0) {
          this.inputCallbacks.onRawMidiEvent?.({
            timeStamp: ts,
            type: 'aftertouch',
            ch,
            d1,
            d2: 0,
            portName,
          });
        } else if (cmd === 0xa0) {
          this.inputCallbacks.onRawMidiEvent?.({
            timeStamp: ts,
            type: 'polyAftertouch',
            ch,
            d1,
            d2,
            portName,
          });
        }
      };
      this.attachedInputIds.add(inp.id);
    }
  }

  dispose(): void {
    this.releaseReplayNotes(true);
    this.releaseAllTrackedNotes();
    if (this.access) {
      for (const inp of this.access.inputs.values()) {
        inp.onmidimessage = null;
      }
      this.access.onstatechange = null;
    }
    this.attachedInputIds.clear();
    this.listeners.clear();
  }
}
