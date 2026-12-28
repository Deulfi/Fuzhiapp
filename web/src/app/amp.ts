/**
 * Amp controller: connection, auth, live state and the commands the app uses.
 * Everything here is confirmed on a ZK-502MT (see docs/OPEN_QUESTIONS.md) unless marked.
 */
import { BLUETOOTH_OFF, bluetoothState, BleTransport, knownDevice, pickDevice, rememberDevice } from '../ble/transport';
import { RcspClient } from '../protocol/client';
import type { Frame } from '../protocol/codec';
import { concat, Op, Payload, tlv } from '../protocol/frame';
import { runHandshake } from '../protocol/handshake';
import { EQ_NAMES, FunctionId } from '../protocol/info';
import { checkOutgoing } from '../protocol/safety';
import { beepSet, btNameFrame, wuzhiRead, WuzhiCmd } from '../protocol/wuzhi';
import { errText, loadJson, saveJson, sleep } from '../util';
import { loadTiming, type Timing } from './timing';
import { applyPush, applySysInfo, applyTargetInfo, wantsAux, type AmpState, type Eq, type Source } from './state';

const NAME_PREFIXES = ['wuzhi', 'Wuzhi', 'ZK', 'JL'];
/** User EQ range. The vendor app offers ±12 dB (its EQ readback is dB + 12, §12.4); ±8 is tested on the amp, ±12 not yet [I]. */
export const EQ_GAIN_LIMIT = 12;
export type Status = 'disconnected' | 'connecting' | 'connected';

export interface ActivityEntry {
  time: Date;
  text: string;
  kind: 'info' | 'error';
}

export interface AmpEvents {
  onChange(): void;
  onMessage(text: string, kind?: 'info' | 'error'): void;
  /** Runs on every successful connect, also the one after a rename; connect() waits for it. */
  onConnected(): Promise<void>;
}

/** How long the amp has to push the EQ it uses after an EQ write, before the app reads it back. */
const EQ_CONFIRM_MS = 3000;
/** How long to wait for the push that answers a Wuzhi command. */
const WUZHI_REPLY_MS = 1500;
const SOURCE_NAMES: Record<Source, string> = { bluetooth: 'Bluetooth', aux: 'AUX', idle: 'idle (no source)', other: 'another source' };
const sameEq = (a: Eq | undefined, b: Eq) => !!a && a.mode === b.mode && (b.mode !== 6 || a.gains.every((g, i) => g === b.gains[i]));

/** Set by "Disconnect and stay disconnected"; survives reloads. */
const STAY_KEY = 'wuzhi.stayDisconnected';
const stayDisconnected = () => loadJson(STAY_KEY) === 1;
const setStayDisconnected = (on: boolean) => saveJson(STAY_KEY, on ? 1 : null);

export class Amp {
  status: Status = 'disconnected';
  state: AmpState = {};
  deviceName = '';
  /** Highest gain the user allows. User setting; see `maxGain` for what is actually enforced. */
  gainLimit = 40;
  /** EQ the user asked for but the amp refused (after power-on, until BT audio played; E1). */
  pendingEq: Eq | null = null;
  gainBusy = false;
  /** Plain-language history for the settings sheet, newest first. */
  activity: ActivityEntry[] = [];
  /** Disconnect the phone's audio when switching to AUX. Going back to Bluetooth then takes until it has reconnected. */
  dropPhoneOnAux = false;
  /**
   * AUX priority: while this app is connected, switch back to AUX whenever the amp moves to
   * Bluetooth or goes idle (and a cable is in). Picking Bluetooth in the app pauses it until AUX is picked again.
   */
  auxPriority = false;
  prioritySuspended = false;
  private priorityTries: number[] = [];
  private priorityRunning = false;
  private priorityGaveUp = false;
  /**
   * Holds while a phone disconnect is in progress (dropPhone or setSource): the amp
   * passes through Bluetooth on purpose, so priority must not interfere. A count, so one holder's
   * end can't release another's.
   */
  private dropHolds = 0;
  /** Counts source picks: a switch that still waits for the amp gives way to a newer one. */
  private picks = 0;
  /** True while dropPhone runs (a second press is ignored). */
  private dropRunning = false;
  private recheckTimer: ReturnType<typeof setTimeout> | null = null;

  private device: BluetoothDevice | null = null;
  private transport: BleTransport | null = null;
  private client: RcspClient | null = null;
  private gainTarget: number | null = null;
  private wuzhiWaiters = new Set<{ cmd: number; resolve(d: Uint8Array): void }>();
  private eqSentAt = 0;
  private eqSent: Eq | null = null;
  private eqCheckTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  timing: Timing = loadTiming();

  constructor(private ev: AmpEvents) {}

  /**
   * Highest gain the app will send: the user's limit, never above the amp's own maximum
   * (target info `maxVolume`, 30 on the ZK-502MT) once the amp has reported it. The guard enforces it.
   */
  get maxGain(): number {
    const m = this.state.reportedMax;
    return m ? Math.min(this.gainLimit, m) : this.gainLimit;
  }

  log(text: string, kind: 'info' | 'error' = 'info'): void {
    this.activity.unshift({ time: new Date(), text, kind });
    if (this.activity.length > 200) this.activity.length = 200;
    this.changed();
  }

  /** Show the browser's device chooser, then connect. `all` lists every device (when a rename broke the name filter). */
  async choose(all = false): Promise<void> {
    if ((await bluetoothState()) === 'off') throw new Error(BLUETOOTH_OFF);
    const device = await pickDevice(all ? 'all' : 'name', NAME_PREFIXES);
    // The app may have started connecting by itself while the chooser was open (page load, after a rename).
    if (this.status !== 'disconnected') throw new Error(`Already ${this.status} to ${this.device?.name ?? 'the amp'}.`);
    this.device = device;
    await this.connect();
  }

  /** Reconnect without the chooser to the amp used last, if the browser still allows it. */
  async autoConnect(): Promise<void> {
    if (stayDisconnected()) return; // the user disconnected on purpose
    const d = await knownDevice();
    if (!d) return;
    this.device = d;
    await this.connect().catch(() => {}); // out of range or switched off: the user can press Connect
  }

  /** Connect to the last chosen device again (no chooser). */
  async connect(): Promise<void> {
    // A second connect would build a second client on the same GATT link and a second poll timer.
    if (this.status !== 'disconnected') return;
    if (!this.device) throw new Error('no device chosen');
    // Set before the first await, so a second call during the checks below is turned away.
    this.setStatus('connecting');
    try {
      if ((await bluetoothState()) === 'off') throw new Error(BLUETOOTH_OFF);
      // A device object kept from an earlier connection can go stale (seen on Android: "no longer
      // in range" until the page was reloaded). The browser's own list hands out a fresh one.
      const fresh = await knownDevice();
      if (fresh && fresh.id === this.device.id) this.device = fresh;
    } catch (e) {
      this.setStatus('disconnected');
      throw e;
    }
    setStayDisconnected(false);
    this.deviceName = this.device.name ?? 'Amp';
    const t = new BleTransport(this.device, {
      onRx: () => {},
      onTx: () => {},
      onInfo: () => {},
      // A drop while still connecting is left to the catch below. Showing "disconnected" before this attempt
      // has given up would let a second one start, and this one's cleanup would then close the new link.
      onDisconnect: () => {
        if (this.status === 'connected') this.handleDisconnect();
      },
    });
    t.guard = (bytes) => {
      const v = checkOutgoing(bytes, this.maxGain);
      if (v.action === 'block') throw new Error(`blocked: ${v.reason}`);
    };
    this.transport = t;
    this.client = new RcspClient(t, { onPush: (f) => this.handlePush(f) });
    try {
      await t.connect();
      await this.authenticate();
      this.client.start();
      await this.refresh();
      rememberDevice(this.device);
      this.setStatus('connected');
      this.log(`Connected to ${this.deviceName}`);
      if (this.pollTimer) clearInterval(this.pollTimer);
      this.pollTimer = setInterval(() => void this.poll(), this.timing.pollMs);
      // Nothing is sent on connect: AUX priority only reacts to changes.
      this.prioritySuspended = false;
    } catch (e) {
      t.disconnect();
      this.handleDisconnect();
      throw e;
    }
    this.restarting = false; // before onConnected, which takes a while: another rename meanwhile sets it again
    await this.ev.onConnected();
  }

  /**
   * Disconnect. With `stay`, the app also stops connecting by itself (on page load, after a
   * restart) until the user connects again, so the bridge or the vendor app can take the amp.
   */
  disconnect(stay = false): void {
    if (stay) {
      setStayDisconnected(true);
      this.restarting = false;
      this.log('Disconnected; the app will not reconnect by itself');
    }
    this.transport?.disconnect();
  }

  get hasDevice(): boolean {
    return !!this.device;
  }

  private async authenticate(): Promise<void> {
    let last: unknown;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await runHandshake(this.transport!, { random16: () => crypto.getRandomValues(new Uint8Array(16)), log: () => {} });
        return;
      } catch (e) {
        last = e;
      }
    }
    throw new Error(`authentication failed: ${errText(last)}`);
  }

  /** Re-read everything the amp reports. Each read is tried twice, so one lost frame doesn't drop the connection. */
  async refresh(): Promise<void> {
    await retryOnce(() => this.readTargetInfo());
    const s = await retryOnce(() => this.need().request(Op.GetSysInfo, Payload.sysInfoPublicAll()));
    this.update(applySysInfo(this.state, s.payload));
  }

  private async readTargetInfo(): Promise<void> {
    const t = await this.need().request(Op.GetTargetInfo, Payload.targetInfoAll());
    this.update(applyTargetInfo(this.state, t.payload));
  }

  /**
   * Take over what the amp reported and react to what changed. Every read and push ends here, so a
   * change counts no matter which of them shows it first. While connecting, nothing is sent.
   */
  private update(state: AmpState): void {
    const before = this.state;
    this.state = state;
    if (this.status === 'connected') {
      const cable = before.auxInserted !== undefined && before.auxInserted !== state.auxInserted;
      const phone = before.a2dp !== undefined && before.a2dp !== state.a2dp;
      const source = before.source !== state.source ? state.source : undefined;
      if (cable) this.log(state.auxInserted ? 'AUX cable plugged in' : 'AUX cable unplugged');
      if (phone) this.log(state.a2dp ? 'A phone or computer connected for audio' : 'Bluetooth audio disconnected');
      if (source) this.log(`Amp is now on ${SOURCE_NAMES[source]}`);
      // BT audio may have started: a refused EQ is worth one more try (E1).
      if (source || (phone && state.a2dp)) void this.retryEq().catch(() => {});
      if (cable && state.auxInserted) void this.enforcePriority('cable plugged in');
      if (source) void this.enforcePriority(source === 'idle' ? 'amp went idle' : 'Bluetooth took over');
    }
    this.changed();
  }

  private async poll(): Promise<void> {
    if (this.status !== 'connected' || this.gainBusy) return;
    try {
      await this.readTargetInfo();
    } catch {
      /* a missed poll is harmless */
    }
  }

  // ---------- source ----------
  /**
   * Does nothing if the amp is already on that source (re-selecting it pauses playback).
   * AUX with `dropPhone` while on Bluetooth with a phone connected: only "disconnect classic BT"
   * is sent; the amp then moves to AUX by itself (S8). That command does nothing while on AUX.
   */
  async setSource(source: 'bluetooth' | 'aux', dropPhone = this.dropPhoneOnAux): Promise<void> {
    const pick = ++this.picks;
    if (this.state.source === source) return;
    const c = this.need();
    if (source === 'aux') {
      if (!this.state.auxInserted) throw new Error('No AUX cable plugged in.');
      if (dropPhone && this.state.source === 'bluetooth') {
        await this.readTargetInfo(); // a2dp is polled; make sure it's current
        if (this.state.a2dp) {
          this.dropHolds++;
          try {
            await c.request(Op.DisconnectClassic);
            this.log('Disconnected the phone; the amp moves to AUX by itself');
            if (await this.waitForSource('aux', this.timing.dropWaitMs)) return;
          } finally {
            this.dropHolds--;
          }
          if (pick !== this.picks) return;
          this.log('The amp did not move to AUX after the phone was disconnected; switching directly', 'error');
        }
      }
      await c.request(Op.Function, Uint8Array.of(FunctionId.Public, FunctionId.Aux));
      this.log('Switched to AUX');
    } else {
      await c.request(Op.Function, Uint8Array.of(FunctionId.Public, FunctionId.Bluetooth));
      this.log('Switched to Bluetooth');
    }
  }

  /**
   * Disconnect the phone's (or computer's) Bluetooth audio. BLE control stays connected.
   * The command only works while the amp is on Bluetooth, so from AUX/idle it switches to
   * Bluetooth first; afterwards the amp returns to AUX by itself if a cable is in.
   */
  async dropPhone(): Promise<void> {
    if (this.dropRunning) return;
    this.dropRunning = true;
    this.dropHolds++;
    try {
      await this.dropPhoneNow();
    } finally {
      this.dropHolds--;
      this.dropRunning = false;
    }
    void this.enforcePriority('after disconnecting the phone');
  }

  private async dropPhoneNow(): Promise<void> {
    await this.readTargetInfo();
    if (!this.state.a2dp) {
      this.ev.onMessage('No phone or computer is connected for audio.');
      return;
    }
    const c = this.need();
    if (this.state.source !== 'bluetooth') {
      await c.request(Op.Function, Uint8Array.of(FunctionId.Public, FunctionId.Bluetooth));
      await this.waitForSource('bluetooth', 2000);
    }
    await c.request(Op.DisconnectClassic);
    for (let i = 0; i < 4 && this.state.a2dp; i++) {
      await sleep(750);
      await this.readTargetInfo();
    }
    if (this.state.a2dp) {
      this.log('Asked the amp to disconnect Bluetooth audio, but it is still connected', 'error');
      this.ev.onMessage('The audio device is still connected.', 'error');
    } else {
      this.log('Disconnected Bluetooth audio');
      this.ev.onMessage('Bluetooth audio disconnected. Reconnect from your phone or computer when you need it.');
    }
  }

  /** Resolve true once the amp reports `source` (via its push), false after `ms`. */
  private async waitForSource(source: Source, ms: number): Promise<boolean> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (this.state.source === source) return true;
      await sleep(100);
    }
    return this.state.source === source;
  }

  /** User's own source choice: Bluetooth pauses AUX priority, AUX resumes it. */
  async pickSource(source: 'bluetooth' | 'aux'): Promise<void> {
    if (this.auxPriority) {
      const was = this.prioritySuspended;
      this.prioritySuspended = source === 'bluetooth';
      if (was !== this.prioritySuspended) this.log(this.prioritySuspended ? 'AUX priority paused (you picked Bluetooth)' : 'AUX priority active again');
    }
    await this.setSource(source);
  }

  /**
   * Switch back to AUX if priority says so. A phone connecting often pulls the amp back to
   * Bluetooth a moment later, so every attempt is followed by a re-check. Limited to
   * `timing.priorityMaxPerMinute` per minute and one try per `timing.priorityGapMs`, so it can never loop fast.
   * `timing.priorityDelayMs` (default 0) waits before the first try.
   */
  async enforcePriority(why: string, delayed = false): Promise<void> {
    if (!this.auxPriority || this.prioritySuspended || this.priorityRunning || this.dropHolds > 0) return;
    if (!wantsAux(this.state)) return;
    const now = Date.now();
    this.priorityTries = this.priorityTries.filter((t) => now - t < 60_000);
    if (!delayed && this.timing.priorityDelayMs > 0) return this.scheduleRecheck(this.timing.priorityDelayMs);
    if (this.priorityTries.length >= this.timing.priorityMaxPerMinute) {
      if (!this.priorityGaveUp) this.log('AUX priority: giving up for a minute (the amp keeps going back to Bluetooth)', 'error');
      this.priorityGaveUp = true;
      return this.scheduleRecheck(60_000 - (now - this.priorityTries[0]!)); // when the oldest try stops counting
    }
    const wait = this.timing.priorityGapMs - (now - (this.priorityTries.at(-1) ?? 0));
    if (wait > 0) return this.scheduleRecheck(wait);
    this.priorityGaveUp = false;
    this.priorityTries.push(now);
    this.priorityRunning = true;
    this.log(`AUX priority: back to AUX (${why})`);
    try {
      await this.setSource('aux', false); // priority never disconnects the phone
    } catch (e) {
      this.log(`AUX priority could not switch: ${errText(e)}`, 'error');
    } finally {
      this.priorityRunning = false;
    }
    this.scheduleRecheck(this.timing.priorityRecheckMs);
  }

  private scheduleRecheck(ms: number): void {
    if (this.recheckTimer) clearTimeout(this.recheckTimer);
    this.recheckTimer = setTimeout(async () => {
      this.recheckTimer = null;
      if (this.status !== 'connected') return;
      try {
        await this.readTargetInfo();
      } catch {
        // No answer: look again later, or the amp stays on Bluetooth. After a drop there is nothing to check.
        if (this.status === 'connected') this.scheduleRecheck(this.timing.priorityRecheckMs);
        return;
      }
      void this.enforcePriority('still not on AUX', true);
    }, ms);
  }

  // ---------- gain ----------
  /** Gain to go back to after a mute; null when not muted. */
  private unmuteTo: number | null = null;

  get muted(): boolean {
    return this.unmuteTo !== null && this.state.volume === 0;
  }
  get unmuteGain(): number | null {
    return this.unmuteTo;
  }

  /**
   * Mute: gain to 0 in one write (lowering needs no stepping). Pressed again: back to the
   * old gain, stepped like any increase and never above the gain limit.
   */
  async toggleMute(): Promise<void> {
    if (this.muted) {
      const to = this.unmuteTo!;
      this.unmuteTo = null;
      this.log(`Unmute: gain back to ${Math.min(to, this.maxGain)}`);
      await this.setGain(to);
      return;
    }
    const from = this.gainTarget ?? this.state.volume; // mid-ramp: unmute goes to where the ramp was heading
    if (!from || !this.state.volume) return; // gain unknown, already 0 or already muting
    this.unmuteTo = from;
    this.log(`Mute (gain was ${from})`);
    await this.setGain(0); // mid-ramp this only moves the target: the running loop sends 0 next
  }

  private async writeGain(v: number): Promise<void> {
    try {
      await this.need().request(Op.SetSysInfo, concat(Uint8Array.of(FunctionId.Public), tlv(1, Uint8Array.of(v))));
    } catch (e) {
      // The amp may have taken it and only the reply got lost. Read the gain back: a step from the old value could jump up.
      this.state = { ...this.state, volume: undefined };
      await this.readTargetInfo();
      if (this.state.volume !== v) throw e;
    }
    this.state = { ...this.state, volume: v };
    this.changed();
  }

  /** Move gain toward `target` one step at a time. A new call while running just moves the target. */
  async setGain(target: number): Promise<void> {
    target = Math.max(0, Math.min(Math.round(target), this.maxGain));
    if (target !== 0) this.unmuteTo = null; // a new gain ends the mute
    if (this.gainBusy) {
      this.gainTarget = target;
      return;
    }
    if (this.state.volume === undefined || this.state.volume === target) return this.changed(); // nothing sent: redraw the real gain
    const from = this.state.volume;
    this.gainTarget = target;
    this.gainBusy = true;
    try {
      while (this.gainTarget !== null && this.state.volume !== this.gainTarget) {
        const now: number = this.state.volume!;
        let next = now + Math.sign(this.gainTarget - now);
        // Two drops go in one write: to 0 (mute), and down to the limit from above it (gain set by
        // another app), because the guard blocks every value up there.
        if (this.gainTarget === 0) next = 0;
        else if (now > this.maxGain) next = this.maxGain;
        await this.writeGain(next);
        await sleep(this.timing.gainStepMs);
      }
    } catch (e) {
      this.unmuteTo = null; // a failed mute leaves no unmute target behind
      throw e;
    } finally {
      this.gainBusy = false;
      this.gainTarget = null;
      this.log(`Gain ${from} → ${this.state.volume ?? 'unknown'}`);
    }
  }

  // ---------- EQ ----------
  /** Preset (mode 0–5): the amp fills in its own curve. User (6): our gains, ±EQ_GAIN_LIMIT dB. Skips if already set. */
  async setEq(mode: number, gains?: number[], force = false): Promise<void> {
    const g = (gains ?? this.state.eq?.gains ?? Array(10).fill(0)).map((v) =>
      Math.max(-EQ_GAIN_LIMIT, Math.min(EQ_GAIN_LIMIT, Math.round(v))),
    );
    const eq: Eq = { mode, gains: g };
    if (!force) {
      this.pendingEq = null; // a new choice replaces the one the amp refused
      // While a write is unanswered, state.eq is not what the amp ends up with: send this one too.
      if (!this.eqSent && sameEq(this.state.eq, eq)) return this.changed();
    }
    this.eqSent = eq;
    this.eqSentAt = Date.now();
    await this.need().request(Op.SetSysInfo, concat(Uint8Array.of(FunctionId.Public), tlv(4, Uint8Array.of(mode, ...g))));
    this.scheduleEqCheck();
  }

  /**
   * Fallback when the amp's EQ push is slow or missing: once the window has passed, read the
   * EQ back and judge that instead, so a refusal is never silently missed.
   */
  private scheduleEqCheck(): void {
    if (this.eqCheckTimer) clearTimeout(this.eqCheckTimer);
    this.eqCheckTimer = setTimeout(async () => {
      this.eqCheckTimer = null;
      if (!this.eqSent || this.status !== 'connected') return;
      let state: AmpState;
      try {
        const s = await this.need().request(Op.GetSysInfo, Payload.sysInfoPublicAll());
        state = applySysInfo(this.state, s.payload);
      } catch {
        this.eqSent = null; // can't tell; the next EQ write starts over
        return;
      }
      if (state.eq) this.checkEq(state.eq, true);
      this.update(state);
    }, EQ_CONFIRM_MS);
  }

  /** Try a refused EQ again (after BT audio has played). */
  async retryEq(): Promise<void> {
    if (this.pendingEq) await this.setEq(this.pendingEq.mode, this.pendingEq.gains, true);
  }

  // ---------- device settings (§12.2) ----------
  async readBeep(): Promise<void> {
    await this.wuzhiSend(wuzhiRead(WuzhiCmd.BeepRead), WuzhiCmd.BeepRead);
  }

  /** The amp acknowledges a beep write with a pushed `AA 02 02 80 55` (A1), not a response frame. */
  async setBeep(on: boolean, volume: number): Promise<void> {
    if (!on) volume = Math.min(volume, this.maxGain); // turning it off must work whatever volume the amp has stored
    if (volume > this.gainLimit) throw new Error(`Beep volume is above your gain limit (${this.gainLimit}).`);
    const ack = await this.wuzhiSend(beepSet(on, volume), WuzhiCmd.BeepSet);
    this.state = { ...this.state, beep: { on, volume } };
    if (ack) {
      this.log(`Beep ${on ? `on, volume ${volume}` : 'off'}`);
    } else {
      this.log('The amp did not confirm the beep change; reading it back', 'error');
      await this.readBeep(); // the push (if any) puts the amp's real value in state
    }
  }

  /**
   * The amp restarts by itself after a rename; the link drops (A7). No reply is known (§12.2),
   * so the frame goes out without waiting, and `restarting` is set first: the link may drop
   * before anything else happens.
   */
  async rename(name: string): Promise<void> {
    const frame = btNameFrame(name); // validates before anything changes
    const c = this.need();
    this.restarting = true; // handleDisconnect starts reconnecting when the link drops
    try {
      await c.send(Op.Custom, frame);
    } catch (e) {
      this.restarting = false;
      throw e;
    }
    this.log(`Renamed to "${name}"; the amp restarts now`);
  }

  // ---------- internals ----------
  /**
   * Wuzhi commands are answered with a pushed 0xFF command, not an RCSP response frame (§12.2),
   * so `frame` is sent without waiting for a response; a push with `replyCmd` resolves the waiter.
   * Resolves null if none arrives in time.
   */
  private async wuzhiSend(frame: Uint8Array, replyCmd: number): Promise<Uint8Array | null> {
    const c = this.need();
    let resolve!: (d: Uint8Array) => void;
    const reply = new Promise<Uint8Array>((r) => (resolve = r));
    const waiter = { cmd: replyCmd, resolve };
    this.wuzhiWaiters.add(waiter);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await c.send(Op.Custom, frame);
      const timeout = new Promise<null>((r) => (timer = setTimeout(() => r(null), WUZHI_REPLY_MS)));
      return await Promise.race([reply, timeout]);
    } finally {
      clearTimeout(timer);
      this.wuzhiWaiters.delete(waiter);
    }
  }

  private handlePush(f: Frame): void {
    const { state, events } = applyPush(this.state, f);
    for (const e of events) {
      if (e.kind === 'eq') this.checkEq(e.eq);
      else for (const w of this.wuzhiWaiters) if (w.cmd === e.cmd) w.resolve(e.data);
    }
    // Only on a change (the amp repeats this push 2–4 times): a phone may have come or gone, which the amp doesn't push.
    if (state.source !== this.state.source) void this.readTargetInfo().catch(() => {});
    this.update(state);
  }

  /** The amp answers an EQ write with the EQ it actually uses. A different mode means refused (E1). */
  private checkEq(eq: Eq, readBack = false): void {
    const sent = this.eqSent;
    if (!sent || (!readBack && Date.now() - this.eqSentAt > EQ_CONFIRM_MS)) return;
    // A change to yet another EQ answers an earlier, quickly replaced choice; the answer to this one follows.
    if (!readBack && eq.mode !== sent.mode && eq.mode !== this.state.eq?.mode) return;
    this.eqSent = null;
    if (this.eqCheckTimer) clearTimeout(this.eqCheckTimer);
    this.eqCheckTimer = null;
    if (eq.mode !== sent.mode) {
      this.pendingEq = sent;
      this.log(`The amp refused EQ ${EQ_NAMES[sent.mode]} (it stays on ${EQ_NAMES[eq.mode]})`, 'error');
      this.ev.onMessage('The amp ignored the EQ change. After switching on, it only accepts EQ presets once it has played Bluetooth audio. Play something over Bluetooth, then try again.', 'error');
    } else {
      this.pendingEq = null;
      this.log(`EQ set to ${EQ_NAMES[eq.mode]}`);
    }
  }

  private need(): RcspClient {
    if (!this.client || this.status === 'disconnected') throw new Error('Not connected.');
    return this.client;
  }

  /** Set after a rename: the amp restarts by itself, and the app reconnects (A7). */
  restarting = false;
  private reconnecting = false;

  private async reconnectAfterRestart(): Promise<void> {
    this.reconnecting = true;
    const end = Date.now() + 45_000;
    await sleep(4000); // give the amp time to boot
    try {
      // stops when the user connects by hand or disconnects with "stay disconnected"
      while (Date.now() < end && this.status === 'disconnected' && !stayDisconnected()) {
        try {
          await this.connect();
          // An EQ sent by onConnected may be refused, which shows a message of its own. Wait for that: the reminder below matters more.
          for (let i = 0; i < 40 && this.eqSent; i++) await sleep(100);
          if (!this.transport) continue; // the link dropped again meanwhile
          this.log('Reconnected after the restart');
          this.ev.onMessage(
            'Reconnected. If your phone or computer no longer plays to the amp, remove it from its Bluetooth list and pair it again under the new name.',
          );
          return;
        } catch {
          for (let i = 0; i < 30 && !stayDisconnected(); i++) await sleep(100);
        }
      }
      this.restarting = false;
      if (this.status === 'disconnected' && !stayDisconnected()) this.log('Could not reconnect after the restart. Press Connect.', 'error');
    } finally {
      this.reconnecting = false;
      this.changed();
    }
  }

  private handleDisconnect(): void {
    if (this.recheckTimer) clearTimeout(this.recheckTimer);
    this.recheckTimer = null;
    if (this.eqCheckTimer) clearTimeout(this.eqCheckTimer);
    this.eqCheckTimer = null;
    this.eqSent = null; // its answer is not coming any more
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    this.client?.stop();
    this.client = null;
    this.transport = null;
    this.gainBusy = false;
    if (this.status === 'connected') this.log(this.restarting ? 'Amp is restarting' : 'Disconnected from the amp');
    if (this.restarting && !this.reconnecting) void this.reconnectAfterRestart();
    this.setStatus('disconnected');
  }

  private setStatus(s: Status): void {
    this.status = s;
    this.changed();
  }

  private changed(): void {
    this.ev.onChange();
  }
}

async function retryOnce<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch {
    return fn();
  }
}
