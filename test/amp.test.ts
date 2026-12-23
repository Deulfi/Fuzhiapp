import { afterEach, describe, expect, it, vi } from 'vitest';
import { Amp } from '../src/app/amp';
import { concat, Op, tlv } from '../src/protocol/frame';
import { fromHex, toHex } from '../src/protocol/hex';
import { FunctionId } from '../src/protocol/info';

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

const newAmp = () => new Amp({ onChange: () => {}, onMessage: () => {} });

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

describe('AUX priority', () => {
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
