import { afterEach, describe, expect, it, vi } from 'vitest';
import { Amp, type AmpEvents } from '../src/app/amp';
import type { RcspClient } from '../src/protocol/client';
import { concat, Op, tlv } from '../src/protocol/frame';
import { fromHex, toHex } from '../src/protocol/hex';
import { FunctionId } from '../src/protocol/info';
import { fakeAmp } from './fake-amp';

/** The private parts of Amp these tests reach into. */
interface Internals {
  client: unknown;
  device: unknown;
  wuzhiWaiters: Set<unknown>;
  handlePush(f: unknown): void;
  poll(): Promise<void>;
  reconnectAfterRestart(): Promise<void>;
}
const internals = (a: Amp) => a as unknown as Internals;

const newAmp = (ev: Partial<AmpEvents> = {}) => new Amp({ onChange: () => {}, onMessage: () => {}, onConnected: async () => {}, ...ev });

/** Connected but without a link: any command that would be sent throws "Not connected", so resolving proves nothing was sent. */
const idleAmp = () => {
  const a = newAmp();
  a.status = 'connected';
  return a;
};

/**
 * Connected to a fake link that records what is sent. `onSend` can answer a plain send with a push;
 * `answer` gives the reply to a request (default: a bare OK) or throws when none arrives.
 */
const linkedAmp = (onSend?: (a: Amp) => void, answer: (op: number, p: Uint8Array) => Uint8Array = () => new Uint8Array()) => {
  const a = idleAmp();
  a.timing = { ...a.timing, gainStepMs: 0 };
  const requests: { op: number; p: Uint8Array }[] = [];
  const sends: string[] = [];
  internals(a).client = {
    request: async (op: number, p: Uint8Array) => {
      requests.push({ op, p });
      return { status: 0, payload: answer(op, p) };
    },
    send: async (_op: number, p: Uint8Array) => {
      sends.push(toHex(p));
      onSend?.(a);
    },
  };
  /** Gains written so far: the last byte of each write. */
  const gains = () => requests.filter((r) => r.op === Op.SetSysInfo).map((r) => r.p.at(-1)!);
  return { a, requests, sends, gains };
};

/** The amp's answer to GetTargetInfo: gain, phone connected for audio, current source. */
const targetInfo = (gain: number, a2dp: boolean, source: number) =>
  concat(tlv(1, Uint8Array.of(0, gain, 30, 0)), tlv(2, Uint8Array.of(0, 0, 0, 0, 0, 0, 0, a2dp ? 1 : 0)), tlv(4, Uint8Array.of(0, 0, 0, 0x0b, source)));

/** Feed the amp a pushed 0xFF frame carrying these Wuzhi bytes. */
const pushWuzhi = (a: Amp, hex: string) => internals(a).handlePush({ opcode: 0xff, isCommand: true, sn: 0, payload: fromHex(hex) });

describe('connecting', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('does nothing while already connected or connecting', async () => {
    const a = idleAmp();
    await expect(a.connect()).resolves.toBeUndefined(); // no device chosen: would throw if it ran
    a.status = 'connecting';
    await expect(a.connect()).resolves.toBeUndefined();
  });
  it('turns away a second connect during the pre-checks of the first', async () => {
    const a = newAmp();
    internals(a).device = { id: 'amp', name: 'Amp', addEventListener() {}, removeEventListener() {} };
    const first = a.connect(); // waits on the Bluetooth checks first
    expect(a.status).toBe('connecting');
    await expect(a.connect()).resolves.toBeUndefined();
    await expect(first).rejects.toThrow('no GATT server'); // the fake device has no GATT
    expect(a.status).toBe('disconnected');
  });
  it('stops reconnecting after a restart once the user chose to stay disconnected, without an error', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    vi.useFakeTimers();
    const a = newAmp();
    let tries = 0;
    a.connect = async () => {
      tries++;
      throw new Error('amp still booting');
    };
    const loop = internals(a).reconnectAfterRestart();
    await vi.advanceTimersByTimeAsync(5000); // first try fails
    a.disconnect(true);
    await vi.advanceTimersByTimeAsync(60_000);
    await loop;
    expect(tries).toBe(1);
    expect(a.activity.some((x) => x.kind === 'error')).toBe(false);
  });
  it('refuses a device picked while it already connects to another, and stays with that one', async () => {
    const [first, picked] = [fakeAmp({ name: 'First' }), fakeAmp({ name: 'Picked' })];
    vi.stubGlobal('navigator', { bluetooth: { requestDevice: async () => picked.device } });
    const a = newAmp();
    internals(a).device = first.device;
    const connecting = a.connect();
    await expect(a.choose(true)).rejects.toThrow('Already connecting to First');
    await connecting;
    expect(a.status).toBe('connected');
    expect(internals(a).device).toBe(first.device);
    first.drop(); // stops the poll timer
  });
  it('keeps showing "connecting" after a drop until that attempt has given up, so no second one can start and be cut off by it', async () => {
    vi.useFakeTimers();
    const amp = fakeAmp({ silent: true });
    const a = newAmp();
    internals(a).device = amp.device;
    const failed = expect(a.connect()).rejects.toThrow('authentication failed');
    await vi.advanceTimersByTimeAsync(100); // the login waits for an answer
    amp.drop();
    expect(a.status).toBe('connecting');
    await vi.advanceTimersByTimeAsync(2000);
    await failed;
    expect(a.status).toBe('disconnected');
  });
  it('reports every connect, also after a rename, and reminds the user to pair again once the link holds', async () => {
    vi.useFakeTimers();
    const seen: string[] = [];
    const amp = fakeAmp();
    const onConnected = async () => {
      seen.push('connected');
      if (seen.length === 2) amp.drop(); // once more, right after the restart
    };
    const a = newAmp({ onConnected, onMessage: (text) => void seen.push(text) });
    internals(a).device = amp.device;
    const connecting = a.connect();
    await vi.advanceTimersByTimeAsync(100);
    await connecting;
    await a.rename('MyAmp');
    amp.drop(); // the amp restarts
    await vi.advanceTimersByTimeAsync(5000);
    expect(seen).toEqual(['connected', 'connected', 'connected', expect.stringContaining('pair it again')]);
  });
  it('shows the pairing reminder after a refused EQ, and reconnects again when renamed meanwhile', async () => {
    vi.useFakeTimers();
    const seen: string[] = [];
    // Stays on EQ Normal and says so only when asked, 3 s after the write.
    const answer = (op: number) => (op === Op.GetSysInfo ? concat(Uint8Array.of(FunctionId.Public), tlv(4, new Uint8Array(11))) : new Uint8Array());
    const amp = fakeAmp({ answer });
    const a: Amp = newAmp({ onConnected: () => a.setEq(1), onMessage: (text) => void seen.push(text) });
    internals(a).device = amp.device;
    const connecting = a.connect();
    await vi.advanceTimersByTimeAsync(4000);
    await connecting;
    await a.rename('MyAmp');
    amp.drop(); // the amp restarts
    await vi.advanceTimersByTimeAsync(5000);
    await a.rename('My amp'); // connected again, the EQ is not answered yet
    await vi.advanceTimersByTimeAsync(3000);
    const refused = expect.stringContaining('ignored the EQ');
    expect(seen).toEqual([refused, refused, expect.stringContaining('pair it again')]);
    amp.drop(); // the second restart
    await vi.advanceTimersByTimeAsync(5000);
    expect(a.status).toBe('connected');
  });
  it('lets no gain above the limit reach the amp', async () => {
    const amp = fakeAmp();
    const a = newAmp();
    a.gainLimit = 10;
    internals(a).device = amp.device;
    await a.connect();
    const { client } = internals(a) as { client: RcspClient };
    const setGain = (v: number) => client.request(Op.SetSysInfo, concat(Uint8Array.of(FunctionId.Public), tlv(1, Uint8Array.of(v))));
    const before = amp.writes.length;
    await expect(setGain(11)).rejects.toThrow('above the cap 10');
    expect(amp.writes).toHaveLength(before);
    await setGain(10);
    expect(amp.writes).toHaveLength(before + 1);
    amp.drop(); // stops the poll timer
  });
});

describe('changes that would do nothing are not sent', () => {
  it('the current source (selecting it again pauses playback)', async () => {
    const a = idleAmp();
    a.state = { source: 'aux', auxInserted: true, a2dp: true };
    await expect(a.setSource('aux', true)).resolves.toBeUndefined();
    await expect(a.setSource('bluetooth', false)).rejects.toThrow('Not connected');
  });
  it('the same EQ preset or user curve', async () => {
    const a = idleAmp();
    a.state = { eq: { mode: 6, gains: [1, 2, 3, 0, 0, 0, 0, 0, 0, 0] } };
    await expect(a.setEq(6, [1, 2, 3, 0, 0, 0, 0, 0, 0, 0])).resolves.toBeUndefined();
    await expect(a.setEq(6, [1, 2, 4, 0, 0, 0, 0, 0, 0, 0])).rejects.toThrow('Not connected');
  });
  it('the current gain', async () => {
    const a = idleAmp();
    a.state = { volume: 12 };
    await expect(a.setGain(12)).resolves.toBeUndefined();
  });
});

describe('switching to AUX with a phone connected', () => {
  afterEach(() => vi.useRealTimers());
  const onBluetooth = () => {
    const l = linkedAmp(undefined, () => targetInfo(5, true, FunctionId.Bluetooth)); // never leaves Bluetooth
    l.a.state = { source: 'bluetooth', auxInserted: true, a2dp: true };
    return l;
  };
  it('leaves the phone connected unless the option is on', async () => {
    const { a, requests } = onBluetooth();
    await a.setSource('aux');
    expect(requests.map((r) => r.op)).toEqual([Op.Function]);
  });
  it('does not end on AUX when the user goes back to Bluetooth while the app waits for the amp to move', async () => {
    vi.useFakeTimers();
    const { a, requests } = onBluetooth();
    a.dropPhoneOnAux = true;
    const aux = a.setSource('aux');
    await vi.advanceTimersByTimeAsync(1000);
    await a.setSource('bluetooth');
    await vi.advanceTimersByTimeAsync(5000);
    await aux;
    expect(requests.map((r) => r.op)).toEqual([Op.GetTargetInfo, Op.DisconnectClassic]);
  });
});

describe('AUX priority', () => {
  afterEach(() => vi.useRealTimers());
  const switches = (a: Amp) => a.activity.filter((x) => x.text.startsWith('AUX priority: back to AUX')).length;
  it('switches back to AUX when Bluetooth takes over and a cable is in', async () => {
    const a = idleAmp();
    a.auxPriority = true;
    a.state = { source: 'bluetooth', auxInserted: true };
    await a.enforcePriority('test');
    expect(switches(a)).toBe(1);
  });
  it('does nothing when off, without a cable, already on AUX, or paused by the user', async () => {
    for (const setup of [
      (a: Amp) => (a.state = { source: 'bluetooth', auxInserted: true }),
      (a: Amp) => ((a.auxPriority = true), (a.state = { source: 'bluetooth', auxInserted: false })),
      (a: Amp) => ((a.auxPriority = true), (a.state = { source: 'aux', auxInserted: true })),
      (a: Amp) => ((a.auxPriority = true), (a.prioritySuspended = true), (a.state = { source: 'bluetooth', auxInserted: true })),
    ]) {
      const a = idleAmp();
      setup(a);
      await a.enforcePriority('test');
      expect(switches(a)).toBe(0);
    }
  });
  it('never tries twice within 2 s (no fast loop)', async () => {
    const a = idleAmp();
    a.auxPriority = true;
    a.state = { source: 'bluetooth', auxInserted: true };
    await a.enforcePriority('1');
    await a.enforcePriority('2');
    expect(switches(a)).toBe(1);
  });
  it('gives up after 6 switches in a minute, then tries again when the minute is over', async () => {
    vi.useFakeTimers();
    const { a } = linkedAmp(undefined, () => targetInfo(5, true, FunctionId.Bluetooth)); // never leaves Bluetooth
    a.auxPriority = true;
    a.state = { source: 'bluetooth', auxInserted: true };
    await a.enforcePriority('test');
    await vi.advanceTimersByTimeAsync(55_000);
    expect(switches(a)).toBe(6);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(switches(a)).toBeGreaterThan(6);
  });
  it('checks again when the amp does not answer the check after a switch', async () => {
    vi.useFakeTimers();
    let reads = 0;
    const { a } = linkedAmp(undefined, (op) => {
      if (op === Op.GetTargetInfo && ++reads === 1) throw new Error('no reply');
      return targetInfo(5, true, FunctionId.Bluetooth);
    });
    a.auxPriority = true;
    a.state = { source: 'bluetooth', auxInserted: true };
    await a.enforcePriority('test');
    await vi.advanceTimersByTimeAsync(5500); // no answer after 2.5 s, still on Bluetooth after 5 s
    expect(switches(a)).toBe(2);
  });
  it('leaves the phone connected, even with "disconnect the phone" on', async () => {
    const a = idleAmp();
    a.auxPriority = true;
    a.dropPhoneOnAux = true;
    a.state = { source: 'bluetooth', auxInserted: true, a2dp: true };
    await a.enforcePriority('test');
    expect(a.activity.some((x) => x.text.includes('Disconnected the phone'))).toBe(false);
    expect(switches(a)).toBe(1);
  });
  it('switches back when a phone returns right after the app disconnected it', async () => {
    const { a } = linkedAmp();
    a.auxPriority = true;
    a.state = { source: 'bluetooth', auxInserted: true, a2dp: true };
    const switched = a.setSource('aux', true);
    setTimeout(() => pushWuzhi(a, 'aa 02 21 03 55')); // the amp moves to AUX by itself
    await switched;
    pushWuzhi(a, 'aa 02 21 01 55'); // the phone is back
    expect(switches(a)).toBe(1);
  });
  it('switches back once when a poll shows the change before the push does', async () => {
    const { a } = linkedAmp(undefined, () => targetInfo(5, true, FunctionId.Bluetooth));
    a.auxPriority = true;
    a.state = { source: 'aux', auxInserted: true };
    await internals(a).poll();
    pushWuzhi(a, 'aa 02 21 01 55');
    expect(switches(a)).toBe(1);
  });
});

it('sends nothing while connecting, whatever changed since the last connection', async () => {
  const { a, requests } = linkedAmp(undefined, (op) => (op === Op.GetTargetInfo ? targetInfo(5, true, FunctionId.Bluetooth) : Uint8Array.of(FunctionId.Public)));
  a.status = 'connecting';
  a.auxPriority = true;
  a.pendingEq = { mode: 1, gains: Array(10).fill(0) };
  a.state = { source: 'aux', auxInserted: true, a2dp: false };
  await a.refresh();
  expect(requests.map((r) => r.op)).toEqual([Op.GetTargetInfo, Op.GetSysInfo]);
  expect(a.state.source).toBe('bluetooth');
});

describe('gain', () => {
  it('moves one step at a time in either direction', async () => {
    const { a, gains } = linkedAmp();
    a.state = { volume: 3 };
    await a.setGain(6);
    await a.setGain(4);
    expect(gains()).toEqual([4, 5, 6, 5, 4]);
  });
  it('goes straight down to the limit when the amp is above it (the guard blocks every value up there)', async () => {
    const { a, gains } = linkedAmp();
    a.state = { volume: 30 };
    a.gainLimit = 20;
    await a.setGain(18);
    expect(gains()).toEqual([20, 19, 18]);
  });
  it('stops at the lower of the user limit and the maximum the amp reports', () => {
    const a = idleAmp();
    a.state = { reportedMax: 30 };
    a.gainLimit = 40;
    expect(a.maxGain).toBe(30);
    a.gainLimit = 20;
    expect(a.maxGain).toBe(20);
    a.state = {};
    a.gainLimit = 40;
    expect(a.maxGain).toBe(40);
  });
});

describe('a gain write without a reply', () => {
  /** An amp at gain 20 that never answers the first write. `takes`: it applied that one anyway. `readable`: it answers reads. */
  const lossyAmp = ({ takes = true, readable = true } = {}) => {
    let gain = 20;
    let writes = 0;
    const link = linkedAmp(undefined, (op, p) => {
      if (op === Op.SetSysInfo) {
        if (++writes > 1 || takes) gain = p.at(-1)!;
        if (writes === 1) throw new Error('no reply');
      } else if (!readable) throw new Error('no reply');
      return targetInfo(gain, false, FunctionId.Aux);
    });
    link.a.state = { volume: 20 };
    return link;
  };
  it('counts when the amp took it: a mute stays a mute, and the next gain steps up from 0', async () => {
    const { a, gains } = lossyAmp();
    await a.toggleMute();
    expect(a.muted).toBe(true);
    await a.setGain(3);
    expect(gains()).toEqual([0, 1, 2, 3]);
  });
  it('fails when the amp did not take it, and leaves the gain as the amp has it', async () => {
    const { a } = lossyAmp({ takes: false });
    await expect(a.toggleMute()).rejects.toThrow('no reply');
    expect(a.state.volume).toBe(20);
    expect(a.unmuteGain).toBeNull();
  });
  it('leaves the gain unknown when it cannot be read back, and then sends no other gain', async () => {
    const { a, gains } = lossyAmp({ readable: false });
    await expect(a.toggleMute()).rejects.toThrow('no reply');
    expect(a.state.volume).toBeUndefined();
    await a.setGain(21);
    expect(gains()).toEqual([0]);
  });
});

describe('mute', () => {
  it('drops to 0 in one write and steps back up on the second press', async () => {
    const { a, gains } = linkedAmp();
    a.state = { volume: 3 };
    await a.toggleMute();
    expect(gains()).toEqual([0]);
    expect(a.muted).toBe(true);
    await a.toggleMute();
    expect(gains()).toEqual([0, 1, 2, 3]);
    expect(a.muted).toBe(false);
  });
  it('never unmutes above the gain limit', async () => {
    const { a, gains } = linkedAmp();
    a.state = { volume: 5 };
    await a.toggleMute();
    a.gainLimit = 2;
    await a.toggleMute();
    expect(Math.max(...gains())).toBe(2);
  });
  it('leaves no unmute target behind when the write fails', async () => {
    const a = idleAmp(); // no link: the write throws
    a.state = { volume: 6 };
    await expect(a.toggleMute()).rejects.toThrow('Not connected');
    expect(a.unmuteGain).toBeNull();
    a.state = { volume: 0 }; // gain later set to 0 by hand: not a mute
    expect(a.muted).toBe(false);
  });
  it('ends when a new gain is set', async () => {
    const { a } = linkedAmp();
    a.state = { volume: 4 };
    await a.toggleMute();
    await a.setGain(1);
    expect(a.muted).toBe(false);
    expect(a.unmuteGain).toBeNull();
  });
  it('gives way to a gain set before the amp answered, which then steps up from 0', async () => {
    const { a, gains } = linkedAmp();
    a.state = { volume: 20 };
    const mute = a.toggleMute();
    await a.setGain(3);
    await mute;
    expect(gains()).toEqual([0, 1, 2, 3]);
    expect(a.muted).toBe(false);
    expect(a.unmuteGain).toBeNull();
  });
  it('during a gain ramp drops to 0 in one write and unmutes to where the ramp was going', async () => {
    const { a, gains } = linkedAmp();
    a.state = { volume: 10 };
    const ramp = a.setGain(20);
    await new Promise((r) => setTimeout(r, 0)); // let it take a step or two
    await a.toggleMute();
    await ramp;
    expect(gains().at(-1)).toBe(0);
    expect(gains().at(-2)).toBeGreaterThan(10); // the step before was still on the way up: no walk down
    expect(a.muted).toBe(true);
    expect(a.unmuteGain).toBe(20);
  });
});

describe('EQ', () => {
  afterEach(() => vi.useRealTimers());
  const flat = Array<number>(10).fill(0);
  /** On Normal with no phone connected; the next poll finds one. `modes` are the EQ modes written so far. */
  const onNormal = () => {
    vi.useFakeTimers(); // every EQ write starts a 3 s check
    const { a, requests } = linkedAmp(undefined, () => targetInfo(5, true, FunctionId.Aux));
    a.state = { source: 'aux', a2dp: false, eq: { mode: 0, gains: flat } };
    return { a, modes: () => requests.filter((r) => r.op === Op.SetSysInfo).map((r) => r.p[3]), phoneConnects: () => internals(a).poll() };
  };
  /** The amp answers an EQ write by pushing the EQ it uses from then on. */
  const pushEq = (a: Amp, mode: number) =>
    internals(a).handlePush({ opcode: Op.SysInfoPush, isCommand: true, sn: 0, payload: concat(Uint8Array.of(FunctionId.Public), tlv(4, Uint8Array.of(mode, ...flat))) });

  it('sends a refused EQ again when a phone connects', async () => {
    const { a, modes, phoneConnects } = onNormal();
    await a.setEq(1);
    pushEq(a, 0); // refused: it stays on Normal
    expect(a.pendingEq?.mode).toBe(1);
    await phoneConnects();
    expect(modes()).toEqual([1, 1]);
    pushEq(a, 1);
    expect(a.pendingEq).toBeNull();
  });
  it('forgets a refused EQ when another one is picked, even the one the amp already uses', async () => {
    const { a, modes, phoneConnects } = onNormal();
    await a.setEq(1);
    pushEq(a, 0);
    await a.setEq(0);
    expect(a.pendingEq).toBeNull();
    await phoneConnects();
    expect(modes()).toEqual([1]);
  });
  it('ends on the last of two quick picks and does not call the first answer a refusal', async () => {
    const { a, modes } = onNormal();
    await a.setEq(1);
    await a.setEq(0); // the amp has not answered the first one yet
    pushEq(a, 1);
    pushEq(a, 0);
    expect(modes()).toEqual([1, 0]);
    expect(a.pendingEq).toBeNull();
    expect(a.activity.some((x) => x.kind === 'error')).toBe(false);
  });
});

describe('beep and rename', () => {
  it('reads the beep setting with a plain send and takes the value from the push', async () => {
    const { a, sends, requests } = linkedAmp((amp) => pushWuzhi(amp, 'aa 03 12 01 03 55'));
    await a.readBeep();
    expect(requests).toHaveLength(0);
    expect(sends).toEqual(['aa 01 12 55']);
    expect(a.state.beep).toEqual({ on: true, volume: 3 });
    expect(internals(a).wuzhiWaiters.size).toBe(0);
  });
  it("writes beep with a plain send and resolves on the amp's AA 02 02 80 55 ack", async () => {
    const { a, sends, requests } = linkedAmp((amp) => pushWuzhi(amp, 'aa 02 02 80 55'));
    await a.setBeep(true, 5);
    expect(requests).toHaveLength(0);
    expect(sends).toEqual(['aa 03 02 01 05 55']);
    expect(a.state.beep).toEqual({ on: true, volume: 5 });
    expect(a.activity.some((x) => x.kind === 'error')).toBe(false);
  });
  it('turns the beep off even if its volume is above the gain limit', async () => {
    const { a, sends } = linkedAmp((amp) => pushWuzhi(amp, 'aa 02 02 80 55'));
    a.gainLimit = 10;
    await expect(a.setBeep(true, 15)).rejects.toThrow('above your gain limit');
    await a.setBeep(false, 15);
    expect(sends).toEqual(['aa 03 02 00 0a 55']); // at the limit: the guard lets nothing higher through
  });
  it('rename does not wait for a reply and is already marked restarting when the link drops', async () => {
    let restartingAtSend: boolean | undefined;
    const { a, requests } = linkedAmp((amp) => (restartingAtSend = amp.restarting));
    await a.rename('MyAmp');
    expect(requests).toHaveLength(0);
    expect(restartingAtSend).toBe(true);
    expect(a.restarting).toBe(true);
  });
  it('rename with a bad name changes nothing', async () => {
    const { a, sends } = linkedAmp();
    await expect(a.rename('')).rejects.toThrow(RangeError);
    expect(sends).toHaveLength(0);
    expect(a.restarting).toBe(false);
  });
});
