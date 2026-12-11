import { describe, expect, it, vi } from 'vitest';
import { Amp } from '../src/app/amp';

// No link at all: any command that would be sent throws "Not connected", so resolving proves nothing was sent.
const idleAmp = () => {
  const a = new Amp({ onChange: () => {}, onMessage: () => {} });
  a.status = 'connected';
  return a;
};

describe('Amp skips changes that would do nothing', () => {
  it('does not re-select the current source (that pauses playback)', async () => {
    const a = idleAmp();
    a.state = { source: 'aux', auxInserted: true, a2dp: true };
    await expect(a.setSource('aux', true)).resolves.toBeUndefined();
    await expect(a.setSource('bluetooth', false)).rejects.toThrow('Not connected');
  });
  it('does not resend the same EQ preset or user curve', async () => {
    const a = idleAmp();
    a.state = { eq: { mode: 6, gains: [1, 2, 3, 0, 0, 0, 0, 0, 0, 0] } };
    await expect(a.setEq(6, [1, 2, 3, 0, 0, 0, 0, 0, 0, 0])).resolves.toBeUndefined();
    await expect(a.setEq(6, [1, 2, 4, 0, 0, 0, 0, 0, 0, 0])).rejects.toThrow('Not connected');
  });
  it('does not step gain to the value it already has', async () => {
    const a = idleAmp();
    a.state = { volume: 12 };
    await expect(a.setGain(12)).resolves.toBeUndefined();
  });
});

describe('AUX priority', () => {
  const tried = (a: Amp) => a.activity.some((x) => x.text.startsWith('AUX priority: back to AUX'));
  it('switches back to AUX when Bluetooth takes over and a cable is in', async () => {
    const a = idleAmp();
    a.auxPriority = true;
    a.state = { source: 'bluetooth', auxInserted: true };
    await a.enforcePriority('test');
    expect(tried(a)).toBe(true);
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
      expect(tried(a)).toBe(false);
    }
  });
  it('never tries twice within 2 s (no fast loop)', async () => {
    const a = idleAmp();
    a.auxPriority = true;
    a.state = { source: 'bluetooth', auxInserted: true };
    await a.enforcePriority('1');
    await a.enforcePriority('2');
    expect(a.activity.filter((x) => x.text.startsWith('AUX priority: back to AUX'))).toHaveLength(1);
  });
});

describe('AUX priority leaves the phone connected', () => {
  it('only switches the source, even with "disconnect the phone" on', async () => {
    const a = idleAmp();
    a.auxPriority = true;
    a.dropPhoneOnAux = true;
    a.state = { source: 'bluetooth', auxInserted: true, a2dp: true };
    await a.enforcePriority('test');
    expect(a.activity.some((x) => x.text.includes('Disconnected the phone'))).toBe(false);
    expect(a.activity.some((x) => x.text.startsWith('AUX priority: back to AUX'))).toBe(true);
  });
});

describe('Mute', () => {
  /** An amp whose link records every gain written (attr 1 value) and answers OK. */
  const recordingAmp = () => {
    const a = idleAmp();
    const gains: number[] = [];
    (a as unknown as { client: unknown }).client = {
      request: async (_op: number, p: Uint8Array) => {
        gains.push(p[p.length - 1]!);
        return { status: 0, payload: new Uint8Array() };
      },
    };
    a.timing = { ...a.timing, gainStepMs: 0 };
    return { a, gains };
  };
  it('drops to 0 in one write and steps back up on the second press', async () => {
    const { a, gains } = recordingAmp();
    a.state = { volume: 3 };
    await a.toggleMute();
    expect(gains).toEqual([0]);
    expect(a.muted).toBe(true);
    await a.toggleMute();
    expect(gains).toEqual([0, 1, 2, 3]);
    expect(a.muted).toBe(false);
  });
  it('never unmutes above the gain limit', async () => {
    const { a, gains } = recordingAmp();
    a.state = { volume: 5 };
    await a.toggleMute();
    a.gainLimit = 2;
    await a.toggleMute();
    expect(Math.max(...gains)).toBe(2);
  });
  it('a failed mute leaves no unmute target behind', async () => {
    const a = idleAmp();
    (a as unknown as { client: unknown }).client = {
      request: async () => {
        throw new Error('link lost');
      },
    };
    a.state = { volume: 6 };
    await expect(a.toggleMute()).rejects.toThrow('link lost');
    expect(a.unmuteGain).toBeNull();
    a.state = { volume: 0 }; // gain later set to 0 by hand: not a mute
    expect(a.muted).toBe(false);
  });
  it('a new gain ends the mute', async () => {
    const { a } = recordingAmp();
    a.state = { volume: 4 };
    await a.toggleMute();
    await a.setGain(1);
    expect(a.muted).toBe(false);
    expect(a.unmuteGain).toBeNull();
  });
});

describe('review fixes', () => {
  it('reads beep with a plain send and takes the value from the push (no request timeout)', async () => {
    const a = idleAmp();
    const sent: number[] = [];
    (a as unknown as { client: unknown }).client = {
      request: async () => {
        throw new Error('request used for a Wuzhi read');
      },
      send: async (op: number) => {
        sent.push(op);
      },
    };
    await expect(a.readBeep()).resolves.toBeUndefined();
    expect(sent).toEqual([0xff]);
    expect((a as unknown as { wuzhiWaiters: unknown[] }).wuzhiWaiters).toHaveLength(0);
  });

  it('connect does nothing while already connected or connecting', async () => {
    const a = idleAmp();
    await expect(a.connect()).resolves.toBeUndefined(); // no device chosen: would throw if it ran
    a.status = 'connecting';
    await expect(a.connect()).resolves.toBeUndefined();
  });

  it('a second connect during the pre-checks of the first is turned away', async () => {
    const a = new Amp({ onChange: () => {}, onMessage: () => {} });
    (a as unknown as { device: unknown }).device = { id: 'amp', name: 'Amp', addEventListener() {}, removeEventListener() {} };
    const first = a.connect(); // waits on the Bluetooth checks first
    expect(a.status).toBe('connecting');
    await expect(a.connect()).resolves.toBeUndefined();
    await expect(first).rejects.toThrow('no GATT server'); // the fake device has no GATT
    expect(a.status).toBe('disconnected');
  });

  it('never sends gain above the amp-reported maximum', async () => {
    const a = idleAmp();
    a.gainLimit = 40;
    a.state = { reportedMax: 30 };
    expect(a.maxGain).toBe(30);
    a.gainLimit = 20;
    expect(a.maxGain).toBe(20);
    a.state = {};
    a.gainLimit = 40;
    expect(a.maxGain).toBe(40);
  });

  it('the restart reconnect loop honours "stay disconnected" and stays quiet', async () => {
    const store = new Map<string, string>();
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    vi.useFakeTimers();
    try {
      const a = new Amp({ onChange: () => {}, onMessage: () => {} });
      let tries = 0;
      a.connect = async () => {
        tries++;
        throw new Error('amp still booting');
      };
      const loop = (a as unknown as { reconnectAfterRestart(): Promise<void> }).reconnectAfterRestart();
      await vi.advanceTimersByTimeAsync(5000); // first try fails
      a.disconnect(true);
      await vi.advanceTimersByTimeAsync(60_000);
      await loop;
      expect(tries).toBe(1);
      expect(a.activity.some((x) => x.kind === 'error')).toBe(false);
    } finally {
      vi.useRealTimers();
      delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
    }
  });
});

describe('review fixes (2026-12-02)', () => {
  /** A client stub that records sends and requests; `onSend` can answer with a push. */
  const stubAmp = (onSend?: (a: Amp, payload: Uint8Array) => void) => {
    const a = idleAmp();
    const sends: Uint8Array[] = [];
    const requests: Uint8Array[] = [];
    (a as unknown as { client: unknown }).client = {
      request: async (_op: number, p: Uint8Array) => {
        requests.push(p);
        return { status: 0, payload: new Uint8Array() };
      },
      send: async (_op: number, p: Uint8Array) => {
        sends.push(p);
        onSend?.(a, p);
      },
    };
    return { a, sends, requests };
  };
  /** Feed the amp a pushed 0xFF frame carrying the Wuzhi bytes `w`. */
  const pushWuzhi = (a: Amp, w: number[]) =>
    (a as unknown as { handlePush(f: unknown): void }).handlePush({ opcode: 0xff, isCommand: true, sn: 0, payload: Uint8Array.from(w) });

  it('beep write goes out as a plain send and resolves on the amp\'s AA 02 02 80 55 ack', async () => {
    const { a, sends, requests } = stubAmp((amp) => queueMicrotask(() => pushWuzhi(amp, [0xaa, 0x02, 0x02, 0x80, 0x55])));
    await a.setBeep(true, 5);
    expect(requests).toHaveLength(0);
    expect(Array.from(sends[0]!)).toEqual([0xaa, 0x03, 0x02, 0x01, 0x05, 0x55]);
    expect(a.state.beep).toEqual({ on: true, volume: 5 });
    expect(a.activity.some((x) => x.kind === 'error')).toBe(false);
  });

  it('rename sends without waiting and is already marked restarting when the link drops', async () => {
    let restartingAtSend: boolean | undefined;
    const { a, requests } = stubAmp((amp) => (restartingAtSend = amp.restarting));
    await a.rename('MyAmp');
    expect(requests).toHaveLength(0);
    expect(restartingAtSend).toBe(true);
    expect(a.restarting).toBe(true);
  });

  it('rename with a bad name changes nothing', async () => {
    const { a, sends } = stubAmp();
    await expect(a.rename('')).rejects.toThrow(RangeError);
    expect(sends).toHaveLength(0);
    expect(a.restarting).toBe(false);
  });

  it('mute during a gain ramp drops to 0 in one write and unmutes to where the ramp was going', async () => {
    const { a, requests } = stubAmp();
    a.timing = { ...a.timing, gainStepMs: 0 };
    a.state = { volume: 10 };
    const gains = () => requests.map((p) => p[p.length - 1]);
    const ramp = a.setGain(20);
    await new Promise((r) => setTimeout(r, 0)); // let it take a step or two
    await a.toggleMute();
    await ramp;
    const g = gains();
    expect(g.at(-1)).toBe(0);
    expect(g[g.length - 2]).toBeGreaterThan(10); // the step before was still on the way up: no walk down
    expect(a.muted).toBe(true);
    expect(a.unmuteGain).toBe(20);
  });
});
